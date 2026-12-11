import http from "node:http";
import crypto from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { analyzeTriage } from "./triage-engine.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PORT = Number(process.env.PORT) || 3000;
const DEFAULT_DB_PATH = path.join(__dirname, "data", "db.json");
const SEED_PATH = path.join(__dirname, "messages.json");

const BUILTIN_ACCOUNTS = [
    { id: "staff", name: "Meghna Rao", role: "Staff", gender: "Female", label: "Meghna Rao · Helpdesk staff" },
    { id: "aman", name: "Aman Verma", role: "Student", gender: "Male", label: "Aman Verma · Student" },
    { id: "sara", name: "Sara Khan", role: "Student", gender: "Female", label: "Sara Khan · Student" },
];

const TEAM_LABELS = {
    safety: "Safety & Security",
    network: "Network Services",
    facilities: "Facilities & Hostel",
    accounts: "Accounts Office",
    student: "Student Services",
    labs: "Lab Support",
    exams: "Exam Cell",
    general: "General Administration",
};

const MIME_TYPES = {
    ".html": "text/html; charset=utf-8",
    ".js": "text/javascript; charset=utf-8",
    ".mjs": "text/javascript; charset=utf-8",
    ".css": "text/css; charset=utf-8",
    ".json": "application/json; charset=utf-8",
    ".svg": "image/svg+xml",
    ".png": "image/png",
};

const VALID_CATEGORIES = new Set(["safety", "network", "residence", "accounts", "student", "lab", "exams", "other"]);
const VALID_PRIORITIES = new Set(["high", "medium", "low"]);
const VALID_TEAMS = new Set(Object.keys(TEAM_LABELS));
const VALID_STATUSES = new Set(["new", "assigned", "active", "waiting", "resolved"]);
const VALID_GENDERS = new Set(["Male", "Female", "Prefer not to say"]);

function readJsonBody(req) {
    return new Promise((resolve, reject) => {
        const chunks = [];
        let size = 0;
        const maxBytes = 4 * 1024 * 1024; // Allow up to 4 MB for base64 attachments
        req.on("data", chunk => {
            size += chunk.length;
            if (size > maxBytes) {
                reject(new Error("Payload too large"));
                req.destroy();
                return;
            }
            chunks.push(chunk);
        });
        req.on("end", () => {
            try {
                const raw = Buffer.concat(chunks).toString("utf8");
                resolve(raw ? JSON.parse(raw) : {});
            } catch (err) {
                reject(err);
            }
        });
        req.on("error", reject);
    });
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

async function loadSeedMessages() {
    const raw = await fs.readFile(SEED_PATH, "utf8");
    const rows = JSON.parse(raw);
    return rows.map(entry => ({
        ...entry,
        studentId: BUILTIN_ACCOUNTS.find(a => a.role === "Student" && a.name === entry.sender)?.id ?? "",
        subject: entry.text.split(/\r?\n/, 1)[0].trim().slice(0, 78),
        location: "",
        attachments: [],
        channel: "Imported message",
    }));
}

async function readDb(dbPath) {
    try {
        const raw = await fs.readFile(dbPath, "utf8");
        const parsed = JSON.parse(raw);
        return {
            customAccounts: Array.isArray(parsed.customAccounts) ? parsed.customAccounts : [],
            submissions: Array.isArray(parsed.submissions) ? parsed.submissions : [],
            reviews: parsed.reviews && typeof parsed.reviews === "object" ? parsed.reviews : {},
        };
    } catch {
        return { customAccounts: [], submissions: [], reviews: {} };
    }
}

async function writeDb(dbPath, db) {
    await fs.mkdir(path.dirname(dbPath), { recursive: true });
    const tempPath = `${dbPath}.${process.pid}.${Date.now()}.tmp`;
    await fs.writeFile(tempPath, JSON.stringify(db, null, 2), "utf8");
    await fs.rename(tempPath, dbPath);
}

function mergeRequests(seed, db) {
    return [...db.submissions, ...seed].map(entry => ({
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
            ...db.reviews[entry.id],
        },
    }));
}

async function tryGeminiTriage(payload) {
    const apiKey = process.env.GEMINI_API_KEY;
    if (!apiKey) return null;

    const prompt = [
        "You are an experienced Campus Helpdesk triage coordinator.",
        "Return ONLY valid JSON matching this schema:",
        '{"category":"safety|network|residence|accounts|student|lab|exams|other","priority":"high|medium|low","team":"safety|network|facilities|accounts|student|labs|exams|general","nextAction":"concise 1-line action","handoff":"specific instructions telling receiving team where, what happened, what to check, and deadline/safety steps","reply":"brief helpful reply to student","reason":"concise explanation of priority and category signals"}',
        "Guidelines:",
        "- Do NOT treat 'not urgent' or 'urgent care form' as high priority.",
        "- Treat fire alarms, burnt smells, sparking/smoking sockets, people trapped in lifts, acute vomiting/medical emergencies, or missing hall tickets for tomorrow's exam as high priority.",
        "- Understand English and Hinglish.",
        `Subject: ${payload.subject || ""}`,
        `Location: ${payload.location || ""}`,
        `Report: ${payload.text || ""}`,
    ].join("\n");

    const response = await fetch(
        `https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent?key=${encodeURIComponent(apiKey)}`,
        {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
                contents: [{ parts: [{ text: prompt }] }],
                generationConfig: { responseMimeType: "application/json", temperature: 0.2 },
            }),
            signal: AbortSignal.timeout(8000),
        }
    );
    if (!response.ok) return null;
    const data = await response.json();
    const text = data?.candidates?.[0]?.content?.parts?.[0]?.text;
    if (!text) return null;

    const parsed = JSON.parse(text);
    if (
        !VALID_CATEGORIES.has(parsed.category) ||
        !VALID_PRIORITIES.has(parsed.priority) ||
        !VALID_TEAMS.has(parsed.team) ||
        typeof parsed.handoff !== "string" ||
        !parsed.handoff.trim()
    ) {
        return null;
    }

    const baseline = analyzeTriage(payload);
    return {
        ...baseline,
        category: parsed.category,
        priority: parsed.priority,
        team: parsed.team,
        nextAction: typeof parsed.nextAction === "string" && parsed.nextAction.trim() ? parsed.nextAction.trim() : baseline.nextAction,
        handoff: parsed.handoff.trim(),
        reply: typeof parsed.reply === "string" && parsed.reply.trim() ? parsed.reply.trim() : baseline.reply,
        reason: typeof parsed.reason === "string" && parsed.reason.trim() ? parsed.reason.trim() : baseline.reason,
        source: "gemini-assisted",
    };
}

function sendJson(res, status, data) {
    const body = JSON.stringify(data);
    res.writeHead(status, {
        "Content-Type": "application/json; charset=utf-8",
        "Cache-Control": "no-store",
    });
    res.end(body);
}

export function createServer({ dbPath = DEFAULT_DB_PATH } = {}) {
    let writeQueue = Promise.resolve();
    const serializeWrite = fn => {
        const next = writeQueue.then(fn, fn);
        writeQueue = next.catch(() => {});
        return next;
    };

    return http.createServer(async (req, res) => {
        const url = new URL(req.url || "/", `http://${req.headers.host || "localhost"}`);
        const pathname = decodeURIComponent(url.pathname);

        if (req.method === "GET" && pathname === "/api/health") {
            sendJson(res, 200, {
                ok: true,
                mode: process.env.GEMINI_API_KEY ? "gemini+rules" : "smart-rules",
                backend: "json-db",
            });
            return;
        }

        if (req.method === "GET" && pathname === "/api/accounts") {
            const db = await readDb(dbPath);
            sendJson(res, 200, { accounts: [...BUILTIN_ACCOUNTS, ...db.customAccounts] });
            return;
        }

        if (req.method === "POST" && pathname === "/api/accounts") {
            try {
                const payload = await readJsonBody(req);
                const cleanName = String(payload?.name || "").trim().replace(/\s+/g, " ");
                const role = payload?.role;
                const gender = VALID_GENDERS.has(payload?.gender) ? payload.gender : "Prefer not to say";
                const email = String(payload?.email || "").trim();
                const hostelOrRoll = String(payload?.hostelOrRoll || "").trim();
                const team = String(payload?.team || "").trim();

                if (cleanName.length < 2) {
                    sendJson(res, 400, { error: "Enter a full name (at least 2 characters)." });
                    return;
                }
                if (role !== "Student" && role !== "Staff") {
                    sendJson(res, 400, { error: "Choose either Student or Staff account role." });
                    return;
                }

                const created = await serializeWrite(async () => {
                    const db = await readDb(dbPath);
                    const all = [...BUILTIN_ACCOUNTS, ...db.customAccounts];
                    const duplicate = all.find(
                        acc => acc.name.toLowerCase() === cleanName.toLowerCase() && acc.role === role,
                    );
                    if (duplicate) {
                        return { error: `A ${role.toLowerCase()} account for "${cleanName}" already exists.` };
                    }
                    const id = `${role.toLowerCase()}-${crypto.randomUUID().slice(0, 8)}`;
                    const roleTag = role === "Staff"
                        ? (team && TEAM_LABELS[team] ? `${TEAM_LABELS[team]} staff` : "Helpdesk staff")
                        : (hostelOrRoll ? `Student · ${hostelOrRoll}` : "Student");

                    const account = {
                        id,
                        name: cleanName,
                        role,
                        gender,
                        email,
                        hostelOrRoll: role === "Student" ? hostelOrRoll : "",
                        team: role === "Staff" ? team : "",
                        label: `${cleanName} · ${roleTag}`,
                        custom: true,
                        createdAt: new Date().toISOString(),
                    };
                    db.customAccounts.push(account);
                    await writeDb(dbPath, db);
                    return { account };
                });

                if (created.error) {
                    sendJson(res, 409, { error: created.error });
                    return;
                }
                sendJson(res, 201, { account: created.account });
            } catch {
                sendJson(res, 400, { error: "Invalid account payload." });
            }
            return;
        }

        if (req.method === "GET" && pathname === "/api/requests") {
            const [seed, db] = await Promise.all([loadSeedMessages(), readDb(dbPath)]);
            sendJson(res, 200, { requests: mergeRequests(seed, db) });
            return;
        }

        if (req.method === "POST" && pathname === "/api/requests") {
            try {
                const payload = await readJsonBody(req);
                const subject = String(payload?.subject || "").trim();
                const text = String(payload?.text || "").trim();
                const location = String(payload?.location || "").trim();
                const reporter = String(payload?.reporter || "").trim();

                if (!subject || !text) {
                    sendJson(res, 400, { error: "Subject and description are required." });
                    return;
                }

                const result = await serializeWrite(async () => {
                    const db = await readDb(dbPath);
                    const knownAccounts = [...BUILTIN_ACCOUNTS, ...db.customAccounts];
                    const actor = knownAccounts.find(a => a.id === payload?.actorId);
                    if (!actor) {
                        return { status: 401, error: "Valid signed-in account is required." };
                    }
                    const staff = actor.role === "Staff";
                    if (staff && !reporter) {
                        return { status: 400, error: "Student name is required for desk intake." };
                    }

                    const id = "REQ-" + crypto.randomUUID().slice(0, 8).toUpperCase();
                    const request = {
                        id,
                        subject: subject.slice(0, 100),
                        location: location.slice(0, 120),
                        text: text.slice(0, 2400),
                        attachments: sanitizeAttachments(payload?.attachments),
                        sender: staff ? reporter : actor.name,
                        studentId: staff
                            ? (knownAccounts.find(a => a.role === "Student" && a.name.toLowerCase() === reporter.toLowerCase())?.id ?? "")
                            : actor.id,
                        channel: staff ? "Desk intake" : "Student portal",
                        receivedAt: new Date().toISOString(),
                    };
                    db.submissions.unshift(request);
                    await writeDb(dbPath, db);
                    return { status: 201, request };
                });

                if (result.error) {
                    sendJson(res, result.status, { error: result.error });
                    return;
                }
                sendJson(res, 201, { request: result.request });
            } catch {
                sendJson(res, 400, { error: "Invalid request payload." });
            }
            return;
        }

        const reviewMatch = pathname.match(/^\/api\/requests\/([^/]+)\/review$/);
        if (req.method === "PATCH" && reviewMatch) {
            try {
                const requestId = decodeURIComponent(reviewMatch[1]);
                const payload = await readJsonBody(req);

                const result = await serializeWrite(async () => {
                    const db = await readDb(dbPath);
                    const knownAccounts = [...BUILTIN_ACCOUNTS, ...db.customAccounts];
                    const actor = knownAccounts.find(a => a.id === payload?.actorId);
                    if (!actor || actor.role !== "Staff") {
                        return { status: 403, error: "Only desk staff can update a request." };
                    }

                    const changes = payload?.changes || {};
                    if (changes.status && !VALID_STATUSES.has(changes.status)) {
                        return { status: 400, error: "Invalid status value." };
                    }
                    const previous = db.reviews[requestId] ?? {};
                    const nowIso = new Date().toISOString();
                    const hasAssignment = Boolean(changes.team);
                    const assignedAt = hasAssignment ? (previous.assignedAt || nowIso) : (previous.assignedAt || "");
                    const resolvedAt = changes.status === "resolved" ? (previous.resolvedAt || nowIso) : "";
                    const nextStatus = changes.status || previous.status || "new";
                    const prevHistory = Array.isArray(previous.statusHistory) ? previous.statusHistory : [];
                    const statusChanged = nextStatus !== (previous.status || "new");

                    const nextReview = {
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

                    db.reviews[requestId] = nextReview;
                    await writeDb(dbPath, db);
                    return { status: 200, review: nextReview };
                });

                if (result.error) {
                    sendJson(res, result.status, { error: result.error });
                    return;
                }
                sendJson(res, 200, { review: result.review });
            } catch {
                sendJson(res, 400, { error: "Invalid review payload." });
            }
            return;
        }

        const updateMatch = pathname.match(/^\/api\/requests\/([^/]+)\/updates$/);
        if (req.method === "POST" && updateMatch) {
            try {
                const requestId = decodeURIComponent(updateMatch[1]);
                const payload = await readJsonBody(req);
                const text = String(payload?.text || "").trim();
                if (!text) {
                    sendJson(res, 400, { error: "Update text is required." });
                    return;
                }

                const result = await serializeWrite(async () => {
                    const db = await readDb(dbPath);
                    const knownAccounts = [...BUILTIN_ACCOUNTS, ...db.customAccounts];
                    const actor = knownAccounts.find(a => a.id === payload?.actorId);
                    if (!actor || actor.role !== "Staff") {
                        return { status: 403, error: "Only desk staff can send updates." };
                    }

                    const previous = db.reviews[requestId] ?? {};
                    const nowIso = new Date().toISOString();
                    const update = {
                        text: text.slice(0, 1200),
                        author: actor.name,
                        at: nowIso,
                        attachments: sanitizeAttachments(payload?.attachments),
                    };
                    const nextReview = {
                        ...previous,
                        firstResponseAt: previous.firstResponseAt || previous.updates?.[0]?.at || nowIso,
                        updatedAt: nowIso,
                        updates: [...(previous.updates ?? []), update],
                    };
                    db.reviews[requestId] = nextReview;
                    await writeDb(dbPath, db);
                    return { status: 201, review: nextReview };
                });

                if (result.error) {
                    sendJson(res, result.status, { error: result.error });
                    return;
                }
                sendJson(res, 201, { review: result.review });
            } catch {
                sendJson(res, 400, { error: "Invalid update payload." });
            }
            return;
        }

        if (req.method === "POST" && pathname === "/api/triage") {
            try {
                const payload = await readJsonBody(req);
                if (!payload || typeof payload.text !== "string" || !payload.text.trim()) {
                    sendJson(res, 400, { error: "Request text is required for triage." });
                    return;
                }
                let result = null;
                try {
                    result = await tryGeminiTriage(payload);
                } catch {
                    result = null;
                }
                if (!result) {
                    result = analyzeTriage(payload);
                }
                sendJson(res, 200, result);
            } catch {
                sendJson(res, 400, { error: "Invalid JSON payload." });
            }
            return;
        }

        if (req.method !== "GET" && req.method !== "HEAD") {
            sendJson(res, 405, { error: "Method not allowed" });
            return;
        }

        let relativePath = pathname === "/" ? "index.html" : pathname.replace(/^\/+/, "");
        if (relativePath === "data/messages.json") {
            relativePath = "messages.json";
        }

        const resolvedPath = path.resolve(__dirname, relativePath);
        if (!resolvedPath.startsWith(__dirname + path.sep) && resolvedPath !== __dirname) {
            res.writeHead(403);
            res.end("Forbidden");
            return;
        }

        try {
            const content = await fs.readFile(resolvedPath);
            const ext = path.extname(resolvedPath).toLowerCase();
            res.writeHead(200, {
                "Content-Type": MIME_TYPES[ext] || "application/octet-stream",
                "Cache-Control": "no-store",
            });
            res.end(req.method === "HEAD" ? undefined : content);
        } catch {
            res.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" });
            res.end("Not found");
        }
    });
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
    const server = createServer();
    server.listen(PORT, "127.0.0.1", () => {
        console.log(`Campus Helpdesk listening on http://127.0.0.1:${PORT}`);
    });
}
