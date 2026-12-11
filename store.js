const storageKey = "campus-helpdesk-workspace-v2";

export const accounts = [
    { id: "staff", name: "Meghna Rao", role: "Staff", gender: "Female", label: "Meghna Rao · Helpdesk staff" },
    { id: "aman", name: "Aman Verma", role: "Student", gender: "Male", label: "Aman Verma · Student" },
    { id: "sara", name: "Sara Khan", role: "Student", gender: "Female", label: "Sara Khan · Student" },
];

export const VALID_GENDERS = ["Male", "Female", "Prefer not to say"];

export const statuses = {
    new: "New",
    assigned: "Assigned",
    active: "In progress",
    waiting: "Waiting on student",
    resolved: "Resolved",
};

export const teams = {
    safety: "Safety & Security",
    network: "Network Services",
    facilities: "Facilities & Hostel",
    accounts: "Accounts Office",
    student: "Student Services",
    labs: "Lab Support",
    exams: "Exam Cell",
    general: "General Administration",
};

export const availablePriorities = { high: "High", medium: "Medium", low: "Low" };

export const SLA_TARGETS_MS = {
    high: { triageMs: 15 * 60_000, responseMs: 30 * 60_000, resolveMs: 4 * 3600_000, label: "15m triage / 30m reply" },
    medium: { triageMs: 2 * 3600_000, responseMs: 4 * 3600_000, resolveMs: 24 * 3600_000, label: "2h triage / 4h reply" },
    low: { triageMs: 8 * 3600_000, responseMs: 24 * 3600_000, resolveMs: 72 * 3600_000, label: "8h triage / 24h reply" },
};

let backendAvailable = typeof fetch === "function";
let backendState = {
    accounts: null,
    requests: null,
};

function readLocal() {
    try {
        const value = JSON.parse(localStorage.getItem(storageKey) || "{}");
        return {
            submissions: Array.isArray(value?.submissions) ? value.submissions : [],
            reviews: value?.reviews && typeof value.reviews === "object" ? value.reviews : {},
            customAccounts: Array.isArray(value?.customAccounts) ? value.customAccounts : [],
        };
    } catch {
        return { submissions: [], reviews: {}, customAccounts: [] };
    }
}

function persist(data) {
    localStorage.setItem(storageKey, JSON.stringify(data));
}

export function allAccounts() {
    if (Array.isArray(backendState.accounts)) {
        return backendState.accounts;
    }
    const saved = readLocal();
    return [...accounts, ...saved.customAccounts];
}

export function createAccount({ name, role, gender = "Prefer not to say", email = "", hostelOrRoll = "", team = "" }) {
    const cleanName = String(name || "").trim().replace(/\s+/g, " ");
    const cleanEmail = String(email || "").trim();
    const cleanHostel = String(hostelOrRoll || "").trim();
    const cleanTeam = String(team || "").trim();
    const cleanGender = VALID_GENDERS.includes(gender) ? gender : "Prefer not to say";

    if (cleanName.length < 2) {
        throw new Error("Enter a full name (at least 2 characters).");
    }
    if (role !== "Student" && role !== "Staff") {
        throw new Error("Choose either Student or Staff account role.");
    }

    const saved = readLocal();
    const existing = [...accounts, ...saved.customAccounts].find(
        acc => acc.name.toLowerCase() === cleanName.toLowerCase() && acc.role === role,
    );
    if (existing) {
        throw new Error(`A ${role.toLowerCase()} account for "${cleanName}" already exists. Sign in with it instead.`);
    }

    const id = `${role.toLowerCase()}-${crypto.randomUUID().slice(0, 8)}`;
    const roleTag = role === "Staff"
        ? (cleanTeam && teams[cleanTeam] ? `${teams[cleanTeam]} staff` : "Helpdesk staff")
        : (cleanHostel ? `Student · ${cleanHostel}` : "Student");

    const account = {
        id,
        name: cleanName,
        role,
        gender: cleanGender,
        email: cleanEmail,
        hostelOrRoll: role === "Student" ? cleanHostel : "",
        team: role === "Staff" ? cleanTeam : "",
        label: `${cleanName} · ${roleTag}`,
        custom: true,
        createdAt: new Date().toISOString(),
    };

    persist({ ...saved, customAccounts: [...saved.customAccounts, account] });
    return account;
}

function validMessage(entry) {
    return entry && typeof entry.id === "string" && typeof entry.sender === "string" &&
        typeof entry.text === "string" && !Number.isNaN(Date.parse(entry.receivedAt));
}

export async function readSeed() {
    let response = await fetch("./messages.json");
    if (!response.ok) {
        response = await fetch("./data/messages.json");
    }
    if (!response.ok) throw new Error("Sample data could not be loaded.");
    const rows = await response.json();
    if (!Array.isArray(rows) || rows.some(entry => !validMessage(entry))) {
        throw new Error("Sample data should contain complete messages.");
    }
    return rows.map(entry => ({
        ...entry,
        studentId: accounts.find(account => account.role === "Student" && account.name === entry.sender)?.id ?? "",
        subject: entry.text.split(/\r?\n/, 1)[0].trim().slice(0, 78),
        location: "",
        attachments: [],
        channel: "Imported message",
    }));
}

function sanitizeAttachments(attachments) {
    if (!Array.isArray(attachments)) return [];
    return attachments
        .filter(item => item && typeof item.name === "string" && typeof item.dataUrl === "string")
        .slice(0, 3)
        .map(item => ({
            id: item.id || crypto.randomUUID().slice(0, 8),
            name: item.name.slice(0, 120),
            type: String(item.type || "application/octet-stream"),
            size: Number(item.size) || 0,
            dataUrl: item.dataUrl,
        }));
}

function withReviewDefaults(entry, reviewOverride = {}) {
    return {
        attachments: [],
        ...entry,
        review: {
            category: "",
            priority: "",
            team: "",
            nextAction: "",
            handoff: "",
            status: "new",
            triageSource: "",
            corrections: [],
            assignedBy: "",
            assignedAt: "",
            firstResponseAt: "",
            resolvedAt: "",
            updatedAt: "",
            statusHistory: [],
            updates: [],
            ...reviewOverride,
        },
    };
}

export function allRequests(seed) {
    if (Array.isArray(backendState.requests)) {
        return backendState.requests.map(entry => withReviewDefaults(entry, entry.review));
    }
    const saved = readLocal();
    return [...saved.submissions, ...seed].map(entry => withReviewDefaults(entry, saved.reviews[entry.id]));
}

export function submitRequest({ reporter, subject, location, text, attachments = [] }, actor) {
    const saved = readLocal();
    const knownAccounts = [...accounts, ...saved.customAccounts];
    const id = "REQ-" + crypto.randomUUID().slice(0, 8).toUpperCase();
    const staff = actor.role === "Staff";
    const request = {
        id,
        subject,
        location,
        text,
        attachments: sanitizeAttachments(attachments),
        sender: staff ? reporter : actor.name,
        studentId: staff ? (knownAccounts.find(account => account.role === "Student" &&
            account.name.toLowerCase() === reporter.toLowerCase())?.id ?? "") : actor.id,
        channel: staff ? "Desk intake" : "Student portal",
        receivedAt: new Date().toISOString(),
    };
    persist({ ...saved, submissions: [request, ...saved.submissions] });
    return id;
}

export function saveReview(id, changes, actor) {
    if (actor.role !== "Staff") throw new Error("Only desk staff can update a request.");
    const saved = readLocal();
    const previous = saved.reviews[id] ?? {};
    const nowIso = new Date().toISOString();
    const hasAssignment = Boolean(changes.team);
    const assignedAt = hasAssignment ? (previous.assignedAt || nowIso) : (previous.assignedAt || "");
    const resolvedAt = changes.status === "resolved" ? (previous.resolvedAt || nowIso) : "";
    const nextStatus = changes.status || previous.status || "new";
    const prevHistory = Array.isArray(previous.statusHistory) ? previous.statusHistory : [];
    const statusChanged = nextStatus !== (previous.status || "new");

    saved.reviews[id] = {
        ...previous,
        ...changes,
        status: nextStatus,
        assignedBy: hasAssignment ? (previous.assignedBy || actor.name) : (previous.assignedBy ?? ""),
        assignedAt,
        resolvedAt,
        updatedAt: nowIso,
        statusHistory: statusChanged
            ? [...prevHistory, { status: nextStatus, by: actor.name, at: nowIso }]
            : prevHistory,
    };
    persist(saved);
}

export function sendUpdate(id, text, actor, attachments = []) {
    if (actor.role !== "Staff") throw new Error("Only desk staff can send updates.");
    const saved = readLocal();
    const previous = saved.reviews[id] ?? {};
    const nowIso = new Date().toISOString();
    const update = {
        text,
        author: actor.name,
        at: nowIso,
        attachments: sanitizeAttachments(attachments),
    };
    saved.reviews[id] = {
        ...previous,
        firstResponseAt: previous.firstResponseAt || previous.updates?.[0]?.at || nowIso,
        updatedAt: nowIso,
        updates: [...(previous.updates ?? []), update],
    };
    persist(saved);
}

// --- Backend API integration (server.mjs + data/db.json) with static fallback ---

export async function syncFromBackend() {
    if (!backendAvailable) return false;
    try {
        const [accRes, reqRes] = await Promise.all([
            fetch("./api/accounts"),
            fetch("./api/requests"),
        ]);
        if (!accRes.ok || !reqRes.ok) {
            if (accRes.status === 404 || reqRes.status === 404) {
                backendAvailable = false;
            }
            return false;
        }
        const [accData, reqData] = await Promise.all([accRes.json(), reqRes.json()]);
        if (Array.isArray(accData?.accounts)) backendState.accounts = accData.accounts;
        if (Array.isArray(reqData?.requests)) backendState.requests = reqData.requests;
        return true;
    } catch {
        backendAvailable = false;
        return false;
    }
}

export async function createAccountRemote(payload) {
    if (backendAvailable) {
        try {
            const res = await fetch("./api/accounts", {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify(payload),
            });
            if (res.status === 404 || res.status === 405) {
                backendAvailable = false;
            } else {
                const data = await res.json();
                if (!res.ok) throw new Error(data.error || "Could not create account.");
                await syncFromBackend();
                return data.account;
            }
        } catch (err) {
            if (backendAvailable && err?.message && !/fetch/i.test(err.message)) {
                throw err;
            }
            backendAvailable = false;
        }
    }
    return createAccount(payload);
}

export async function submitRequestRemote(values, actor) {
    if (backendAvailable) {
        try {
            const res = await fetch("./api/requests", {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({ ...values, actorId: actor.id }),
            });
            if (res.status === 404 || res.status === 405) {
                backendAvailable = false;
            } else {
                const data = await res.json();
                if (!res.ok) throw new Error(data.error || "Could not save request.");
                await syncFromBackend();
                return data.request.id;
            }
        } catch (err) {
            if (backendAvailable && err?.message && !/fetch/i.test(err.message)) {
                throw err;
            }
            backendAvailable = false;
        }
    }
    return submitRequest(values, actor);
}

export async function saveReviewRemote(id, changes, actor) {
    if (actor.role !== "Staff") throw new Error("Only desk staff can update a request.");
    if (backendAvailable) {
        try {
            const res = await fetch(`./api/requests/${encodeURIComponent(id)}/review`, {
                method: "PATCH",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({ actorId: actor.id, changes }),
            });
            if (res.status === 404 || res.status === 405) {
                backendAvailable = false;
            } else {
                const data = await res.json();
                if (!res.ok) throw new Error(data.error || "Could not save review.");
                await syncFromBackend();
                return data.review;
            }
        } catch (err) {
            if (backendAvailable && err?.message && !/fetch/i.test(err.message)) {
                throw err;
            }
            backendAvailable = false;
        }
    }
    saveReview(id, changes, actor);
    return null;
}

export async function sendUpdateRemote(id, text, actor, attachments = []) {
    if (actor.role !== "Staff") throw new Error("Only desk staff can send updates.");
    if (backendAvailable) {
        try {
            const res = await fetch(`./api/requests/${encodeURIComponent(id)}/updates`, {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({ actorId: actor.id, text, attachments }),
            });
            if (res.status === 404 || res.status === 405) {
                backendAvailable = false;
            } else {
                const data = await res.json();
                if (!res.ok) throw new Error(data.error || "Could not send update.");
                await syncFromBackend();
                return data.review;
            }
        } catch (err) {
            if (backendAvailable && err?.message && !/fetch/i.test(err.message)) {
                throw err;
            }
            backendAvailable = false;
        }
    }
    sendUpdate(id, text, actor, attachments);
    return null;
}

export function formatDuration(ms) {
    if (ms === null || ms === undefined || Number.isNaN(ms)) return "—";
    const clamped = Math.max(0, Math.round(ms / 1000));
    if (clamped < 60) return `${clamped}s`;
    const mins = Math.floor(clamped / 60);
    if (mins < 60) return `${mins}m`;
    const hours = Math.floor(mins / 60);
    const remMins = mins % 60;
    if (hours < 24) return remMins ? `${hours}h ${remMins}m` : `${hours}h`;
    const days = Math.floor(hours / 24);
    const remHours = hours % 24;
    return remHours ? `${days}d ${remHours}h` : `${days}d`;
}

export function responseMetrics(request, now = Date.now()) {
    const receivedMs = Date.parse(request.receivedAt);
    const refNow = Number.isNaN(receivedMs) ? now : Math.max(now, receivedMs);
    const review = request.review || {};
    const firstUpdateAt = review.firstResponseAt || review.updates?.[0]?.at || "";

    const assignedMs = review.assignedAt ? Date.parse(review.assignedAt) : null;
    const responseMs = firstUpdateAt ? Date.parse(firstUpdateAt) : null;
    const resolvedMs = review.resolvedAt ? Date.parse(review.resolvedAt) : null;

    const triageDurationMs = assignedMs !== null && !Number.isNaN(assignedMs)
        ? Math.max(0, assignedMs - receivedMs)
        : null;
    const firstResponseDurationMs = responseMs !== null && !Number.isNaN(responseMs)
        ? Math.max(0, responseMs - receivedMs)
        : null;
    const resolutionDurationMs = resolvedMs !== null && !Number.isNaN(resolvedMs)
        ? Math.max(0, resolvedMs - receivedMs)
        : null;

    const elapsedSinceReportMs = Number.isNaN(receivedMs) ? 0 : Math.max(0, refNow - receivedMs);
    const priority = review.priority || "medium";
    const target = SLA_TARGETS_MS[priority] ?? SLA_TARGETS_MS.medium;

    const effectiveTriageWait = triageDurationMs ?? elapsedSinceReportMs;
    const effectiveReplyWait = firstResponseDurationMs ?? elapsedSinceReportMs;

    let slaState = "on-track";
    if (review.status === "resolved") {
        slaState = (triageDurationMs ?? 0) <= target.triageMs ? "met" : "overdue";
    } else if (
        (triageDurationMs === null && effectiveTriageWait > target.triageMs) ||
        (firstResponseDurationMs === null && effectiveReplyWait > target.responseMs)
    ) {
        slaState = "overdue";
    } else if (
        (triageDurationMs === null && effectiveTriageWait >= target.triageMs * 0.7) ||
        (firstResponseDurationMs === null && effectiveReplyWait >= target.responseMs * 0.7)
    ) {
        slaState = "due-soon";
    }

    return {
        triageDurationMs,
        firstResponseDurationMs,
        resolutionDurationMs,
        elapsedSinceReportMs,
        target,
        slaState,
        isFutureSeed: !Number.isNaN(receivedMs) && receivedMs > now,
    };
}

export function computeDeskMetrics(requests, now = Date.now()) {
    let pendingTriage = 0;
    let routedCount = 0;
    let resolvedCount = 0;
    let overdueCount = 0;
    let highPriorityOpen = 0;
    const triageTimes = [];
    const responseTimes = [];

    for (const request of requests) {
        const metrics = responseMetrics(request, now);
        const status = request.review?.status || "new";
        if (!request.review?.team && status === "new") pendingTriage++;
        if (request.review?.team && status !== "resolved") routedCount++;
        if (status === "resolved") resolvedCount++;
        if (status !== "resolved" && request.review?.priority === "high") highPriorityOpen++;
        if (metrics.slaState === "overdue" && status !== "resolved") overdueCount++;
        if (metrics.triageDurationMs !== null) triageTimes.push(metrics.triageDurationMs);
        if (metrics.firstResponseDurationMs !== null) responseTimes.push(metrics.firstResponseDurationMs);
    }

    const avg = list => (list.length ? list.reduce((a, b) => a + b, 0) / list.length : null);

    return {
        total: requests.length,
        pendingTriage,
        routedCount,
        resolvedCount,
        overdueCount,
        highPriorityOpen,
        avgTriageMs: avg(triageTimes),
        avgFirstResponseMs: avg(responseTimes),
    };
}
