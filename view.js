import { categories } from "./rules.js";
import {
    availablePriorities, computeDeskMetrics, formatDuration, responseMetrics, statuses, teams,
} from "./store.js";
import { isAssistantOffline, suggestTriage } from "./ai.js";
import { findRelatedRequests } from "./triage-engine.js";

export function el(tag, text, className) {
    const element = document.createElement(tag);
    if (text !== undefined) element.textContent = text;
    if (className) element.className = className;
    return element;
}

export function options(select, values, emptyLabel) {
    select.replaceChildren();
    for (const [key, label] of Object.entries(emptyLabel ? { "": emptyLabel, ...values } : values)) {
        const option = el("option", label);
        option.value = key;
        select.append(option);
    }
}

const categoryNames = Object.fromEntries(Object.entries(categories).map(([key, item]) => [key, item.label]));
const dateFormat = new Intl.DateTimeFormat("en-IN", {
    day: "numeric", month: "short", hour: "numeric", minute: "2-digit", timeZone: "Asia/Kolkata",
});
const when = value => dateFormat.format(new Date(value));

const SLA_LABELS = {
    met: "SLA met",
    "on-track": "SLA on track",
    "due-soon": "SLA due soon",
    overdue: "SLA overdue",
};

function formatFileSize(bytes) {
    if (!bytes) return "0 B";
    if (bytes < 1024) return `${bytes} B`;
    return `${Math.round(bytes / 1024)} KB`;
}

function action(label, click, className) {
    const button = el("button", label, className);
    button.type = "button";
    button.addEventListener("click", click);
    return button;
}

function statusPill(status) {
    return el("span", statuses[status] ?? status, "pill pill-" + status);
}

function priorityPill(priority) {
    return el("span", availablePriorities[priority] ?? priority, "pill priority priority-" + priority);
}

function slaPill(slaState) {
    return el("span", SLA_LABELS[slaState] ?? slaState, "pill pill-sla-" + slaState);
}

const PROGRESS_STAGES = [
    { key: "new", label: "New" },
    { key: "assigned", label: "Assigned" },
    { key: "active", label: "In progress" },
    { key: "resolved", label: "Resolved" },
];

export function renderStatusProgressBar(status) {
    const wrap = el("div", undefined, "status-stepper");
    wrap.setAttribute("aria-label", "Report progress");
    const rankMap = { new: 0, assigned: 1, active: 2, waiting: 2, resolved: 3 };
    const currentRank = rankMap[status] ?? 0;

    for (let i = 0; i < PROGRESS_STAGES.length; i++) {
        const stage = PROGRESS_STAGES[i];
        const step = el("div", undefined, "step-item");
        if (i < currentRank || (status === "resolved" && i === 3)) {
            step.classList.add("is-done");
        } else if (i === currentRank) {
            step.classList.add("is-current");
        }
        const dot = el("span", String(i + 1), "step-dot");
        const labelText = status === "waiting" && stage.key === "active" ? "Waiting on student" : stage.label;
        const label = el("span", labelText, "step-label");
        step.append(dot, label);
        wrap.append(step);
    }
    return wrap;
}

export function renderStudentProfile(container, actor, requests, onOpenRequest) {
    container.replaceChildren();

    const profileCard = el("section", undefined, "profile-card");
    const head = el("div", undefined, "profile-head");
    const info = el("div", undefined, "profile-info");
    info.append(
        el("h2", actor.name),
        el("p", [
            "Student",
            actor.hostelOrRoll || null,
            actor.email || null,
            actor.gender ? `Gender: ${actor.gender}` : null,
        ].filter(Boolean).join(" · "), "muted"),
    );

    const openCount = requests.filter(r => r.review.status !== "resolved").length;
    const resolvedCount = requests.filter(r => r.review.status === "resolved").length;
    const stats = el("div", undefined, "profile-stats");
    for (const [lbl, val] of [
        ["Total reports", String(requests.length)],
        ["Open", String(openCount)],
        ["Resolved", String(resolvedCount)],
    ]) {
        const stat = el("div", undefined, "metric-card");
        stat.append(el("span", lbl, "metric-label"), el("strong", val, "metric-value"));
        stats.append(stat);
    }
    head.append(info, stats);
    profileCard.append(head);
    container.append(profileCard);

    const listSection = el("section", undefined, "profile-reports");
    listSection.append(el("h3", "Status of my submitted reports"));
    if (!requests.length) {
        listSection.append(el("p", "You haven't submitted any requests yet. Click New request to submit one.", "empty"));
        container.append(listSection);
        return;
    }

    const cards = el("div", undefined, "progress-cards");
    for (const request of requests) {
        const card = el("article", undefined, "progress-card");
        const top = el("div", undefined, "progress-card-head");
        const titleBox = el("div");
        titleBox.append(
            el("span", `${request.id} · Submitted ${when(request.receivedAt)}`, "row-meta"),
            el("h4", request.subject),
        );
        const badges = el("div", undefined, "badges");
        badges.append(statusPill(request.review.status));
        if (request.review.team && teams[request.review.team]) {
            badges.append(el("span", teams[request.review.team], "pill pill-team"));
        }
        top.append(titleBox, badges);
        card.append(top, renderStatusProgressBar(request.review.status));

        const latestUpdate = request.review.updates?.[request.review.updates.length - 1];
        const summaryText = latestUpdate
            ? `Latest update (${latestUpdate.author}): "${latestUpdate.text}"`
            : (request.review.team
                ? `Assigned to ${teams[request.review.team] ?? request.review.team}${request.review.nextAction ? " — " + request.review.nextAction : ""}`
                : "Awaiting review from helpdesk staff.");
        card.append(el("p", summaryText, "muted"));

        const openBtn = action("Open report details", () => onOpenRequest(request.id), "secondary-action");
        card.append(openBtn);
        cards.append(card);
    }
    listSection.append(cards);
    container.append(listSection);
}

export function renderStaffProgress(container, requests, filterStage, onFilterStage, onOpenRequest, onStatusUpdate) {
    container.replaceChildren();

    const assignedAll = requests.filter(r => Boolean(r.review.team));
    const counts = {
        all: assignedAll.length,
        assigned: assignedAll.filter(r => r.review.status === "assigned").length,
        active: assignedAll.filter(r => r.review.status === "active").length,
        waiting: assignedAll.filter(r => r.review.status === "waiting").length,
        resolved: assignedAll.filter(r => r.review.status === "resolved").length,
    };

    const bar = el("div", undefined, "progress-filter-bar");
    for (const [key, label] of [
        ["all", `All assigned (${counts.all})`],
        ["assigned", `Assigned (${counts.assigned})`],
        ["active", `In progress (${counts.active})`],
        ["waiting", `Waiting on student (${counts.waiting})`],
        ["resolved", `Resolved (${counts.resolved})`],
    ]) {
        const btn = action(label, () => onFilterStage(key), filterStage === key ? "primary" : "secondary-action");
        bar.append(btn);
    }
    container.append(bar);

    const visible = filterStage === "all"
        ? assignedAll
        : assignedAll.filter(r => r.review.status === filterStage);

    if (!visible.length) {
        container.append(el("p", "No assigned requests in this stage yet.", "empty"));
        return;
    }

    const cards = el("div", undefined, "progress-cards");
    for (const request of visible) {
        const card = el("article", undefined, "progress-card");
        const top = el("div", undefined, "progress-card-head");
        const titleBox = el("div");
        titleBox.append(
            el("span", `${request.id} · ${request.sender} · ${when(request.receivedAt)}`, "row-meta"),
            el("h4", request.subject),
        );
        const badges = el("div", undefined, "badges");
        badges.append(statusPill(request.review.status));
        if (request.review.priority) badges.append(priorityPill(request.review.priority));
        badges.append(el("span", teams[request.review.team] ?? request.review.team, "pill pill-team"));
        const sla = responseMetrics(request);
        badges.append(slaPill(sla.slaState));
        top.append(titleBox, badges);

        card.append(top, renderStatusProgressBar(request.review.status));
        if (request.review.nextAction) {
            card.append(el("p", "Next action: " + request.review.nextAction, "location"));
        }
        card.append(el("p", "Handoff: " + request.review.handoff, "muted"));

        const controls = el("div", undefined, "button-row-left");
        for (const [nextStatus, btnLabel] of [
            ["active", "Mark In progress"],
            ["waiting", "Waiting on student"],
            ["resolved", "Mark Resolved"],
        ]) {
            if (request.review.status !== nextStatus) {
                controls.append(action(btnLabel, () => onStatusUpdate(request, nextStatus), "secondary-action"));
            }
        }
        controls.append(action("Open full ticket", () => onOpenRequest(request.id), "primary"));
        card.append(controls);
        cards.append(card);
    }
    container.append(cards);
}

export function renderMetricsBar(container, requests) {
    container.replaceChildren();
    const metrics = computeDeskMetrics(requests);
    const items = [
        { label: "Pending triage", value: String(metrics.pendingTriage), tone: "" },
        { label: "Routed open", value: String(metrics.routedCount), tone: "" },
        { label: "Avg time to assign", value: formatDuration(metrics.avgTriageMs), tone: "" },
        { label: "Avg first reply", value: formatDuration(metrics.avgFirstResponseMs), tone: "" },
        {
            label: "SLA overdue",
            value: String(metrics.overdueCount),
            tone: metrics.overdueCount > 0 ? "metric-alert" : "",
        },
    ];
    for (const item of items) {
        const card = el("div", undefined, `metric-card ${item.tone}`.trim());
        card.append(el("span", item.label, "metric-label"), el("strong", item.value, "metric-value"));
        container.append(card);
    }
}

export function renderList(container, requests, selected, staff, choose) {
    container.replaceChildren();
    if (!requests.length) {
        container.append(el("p", "No requests match this view.", "empty"));
        return;
    }
    for (const request of requests) {
        const row = action(undefined, () => choose(request.id), "request-row");
        row.dataset.id = request.id;
        row.setAttribute("aria-current", String(request.id === selected));
        const meta = el("span", request.id + " · " + (staff ? request.sender : when(request.receivedAt)), "row-meta");
        const title = el("strong", request.subject);
        const badges = el("span", undefined, "badges");
        badges.append(statusPill(request.review.status));
        if (staff && request.review.priority) {
            badges.append(priorityPill(request.review.priority));
        }
        if (staff && request.review.team && teams[request.review.team]) {
            badges.append(el("span", teams[request.review.team], "pill pill-team"));
        }
        if (request.attachments?.length) {
            const count = request.attachments.length;
            badges.append(el("span", `${count} file${count > 1 ? "s" : ""}`, "pill"));
        }
        if (staff && request.review.status !== "resolved") {
            const metrics = responseMetrics(request);
            if (metrics.slaState === "overdue" || metrics.slaState === "due-soon") {
                badges.append(slaPill(metrics.slaState));
            }
        }
        row.append(meta, title, badges);
        container.append(row);
    }
}

function labeled(labelText, control) {
    const label = el("label", labelText);
    label.append(control);
    return label;
}

function selector(name, values, current, emptyLabel) {
    const select = el("select");
    select.name = name;
    options(select, values, emptyLabel);
    select.value = current || "";
    return select;
}

function submitButton(label, className = "primary") {
    const button = el("button", label, className);
    button.type = "submit";
    return button;
}

function computeCorrections(baseline, fields) {
    if (!baseline) return [];
    const tracked = [
        ["category", "Category"],
        ["priority", "Priority"],
        ["team", "Team"],
        ["nextAction", "Next action"],
        ["handoff", "Handoff"],
    ];
    const changed = [];
    for (const [key, label] of tracked) {
        const prev = String(baseline[key] || "").trim();
        const curr = String(fields[key]?.value || "").trim();
        if (curr !== prev) changed.push(label);
    }
    return changed;
}

function renderAttachments(attachments) {
    if (!attachments?.length) return null;
    const wrap = el("div", undefined, "attachment-gallery");
    for (const file of attachments) {
        const card = el("div", undefined, "attachment-item");
        if (file.type?.startsWith("image/") && file.dataUrl?.startsWith("data:image/")) {
            const img = document.createElement("img");
            img.src = file.dataUrl;
            img.alt = file.name;
            img.className = "attachment-thumb";
            card.append(img);
        }
        const meta = el("div", undefined, "attachment-meta");
        const link = document.createElement("a");
        link.href = file.dataUrl;
        link.download = file.name;
        link.textContent = file.name;
        link.className = "attachment-link";
        meta.append(link, el("small", formatFileSize(file.size), "muted"));
        card.append(meta);
        wrap.append(card);
    }
    return wrap;
}

function renderResponseTracker(request, staff) {
    const metrics = responseMetrics(request);
    const box = el("section", undefined, "response-tracker");
    box.setAttribute("aria-label", "Response times");

    const head = el("div", undefined, "tracker-head");
    head.append(el("h3", "Response times & SLA"), slaPill(metrics.slaState));
    box.append(head);

    const grid = el("div", undefined, "tracker-grid");
    const assignValue = metrics.triageDurationMs !== null
        ? formatDuration(metrics.triageDurationMs)
        : (metrics.isFutureSeed ? "Pending triage" : `Waiting (${formatDuration(metrics.elapsedSinceReportMs)})`);
    const replyValue = metrics.firstResponseDurationMs !== null
        ? formatDuration(metrics.firstResponseDurationMs)
        : (metrics.isFutureSeed ? "Awaiting reply" : `Waiting (${formatDuration(metrics.elapsedSinceReportMs)})`);
    const resolveValue = metrics.resolutionDurationMs !== null
        ? formatDuration(metrics.resolutionDurationMs)
        : (request.review.status === "resolved" ? "Resolved" : "Open");

    const stats = [
        ["Time to assign", assignValue],
        ["First student reply", replyValue],
        ["Resolution time", resolveValue],
    ];
    if (staff) {
        stats.push(["SLA target", metrics.target.label]);
    }
    for (const [label, value] of stats) {
        const cell = el("div", undefined, "tracker-cell");
        cell.append(el("span", label, "metric-label"), el("strong", value));
        grid.append(cell);
    }
    box.append(grid);
    return box;
}

function renderSavedAssignment(request, onQuickStatus) {
    const { review } = request;
    if (!review.team || !review.handoff) return null;

    const card = el("section", undefined, "saved-assignment");
    card.setAttribute("aria-label", "Saved assignment");

    const head = el("div", undefined, "assignment-head");
    const titleWrap = el("div", undefined, "assignment-title-wrap");
    titleWrap.append(el("span", "Saved assignment", "assignment-kicker"), el("h3", "Receiving team: " + (teams[review.team] ?? review.team)));
    const badges = el("div", undefined, "badges");
    badges.append(statusPill(review.status));
    if (review.priority) badges.append(priorityPill(review.priority));
    if (review.category && categoryNames[review.category]) {
        badges.append(el("span", categoryNames[review.category], "pill"));
    }
    head.append(titleWrap, badges);
    card.append(head);

    const provenance = [];
    if (review.assignedBy) provenance.push("Approved by " + review.assignedBy);
    if (review.assignedAt) provenance.push(when(review.assignedAt));
    if (review.triageSource === "ai-corrected") {
        const list = review.corrections?.length ? ` (${review.corrections.join(", ")})` : "";
        provenance.push("AI suggestion corrected by staff" + list);
    } else if (review.triageSource === "ai-accepted") {
        provenance.push("AI suggestion approved");
    } else if (review.triageSource === "manual") {
        provenance.push("Routed manually");
    }
    if (provenance.length) {
        card.append(el("p", provenance.join(" · "), "row-meta"));
    }

    const body = el("div", undefined, "assignment-brief");
    if (review.nextAction) {
        const nextBlock = el("div", undefined, "brief-block");
        nextBlock.append(el("strong", "Next action"), el("p", review.nextAction));
        body.append(nextBlock);
    }
    const handoffBlock = el("div", undefined, "brief-block");
    handoffBlock.append(
        el("strong", "What " + (teams[review.team] ?? "the receiving team") + " is expected to do"),
        el("p", review.handoff, "original"),
    );
    body.append(handoffBlock);

    if (request.location) {
        const locBlock = el("div", undefined, "brief-block");
        locBlock.append(el("strong", "Reported location"), el("p", request.location));
        body.append(locBlock);
    }

    card.append(body);

    if (typeof onQuickStatus === "function") {
        const quickRow = el("div", undefined, "button-row-left");
        quickRow.append(el("span", "Update student-visible status:", "row-meta"));
        for (const [nextStatus, btnLabel] of [
            ["active", "Mark In progress"],
            ["waiting", "Waiting on student"],
            ["resolved", "Mark Resolved"],
        ]) {
            if (review.status !== nextStatus) {
                quickRow.append(action(btnLabel, () => onQuickStatus(nextStatus), "secondary-action"));
            }
        }
        card.append(quickRow);
    }

    return card;
}

function assistant(request, peers, reviewForm, replyBox, onBaselineSet) {
    const panel = el("section", undefined, "assistant");
    const header = el("div", undefined, "assistant-head");
    header.append(el("h3", "AI Triage Assistant"), el("span", isAssistantOffline() ? "Unavailable" : "Ready", "assistant-label"));
    const hint = el("p", "Suggests category, priority, receiving team, next action, and a specific handoff. Review and edit any field before approving.");
    const result = el("p", "", "assistant-result");
    result.setAttribute("role", "status");
    const draftArea = el("div", undefined, "draft-area");

    const controls = el("div", undefined, "assistant-controls");
    const generate = action("Generate AI suggestion", () => runSuggestion(), "assistant-button");
    const manualBtn = action("Route manually instead", () => {
        onBaselineSet(null);
        draftArea.replaceChildren();
        result.textContent = "Manual routing active. Complete the triage fields below and approve routing.";
        reviewForm.elements.category.focus();
    }, "secondary-action");
    controls.append(generate, manualBtn);

    async function runSuggestion() {
        generate.disabled = true;
        result.textContent = "Analyzing report for category, urgency, location, and handoff…";
        draftArea.replaceChildren();
        try {
            const { id, subject, location, text, attachments } = request;
            const proposed = await suggestTriage({ id, subject, location, text, peers, attachments });
            if (!proposed) {
                result.textContent = "AI triage suggestion is currently unavailable. Continue with manual triage and routing below.";
                return;
            }

            result.textContent = "Suggestion ready. Review details, load into the form to edit/correct, then approve routing.";
            const summary = el("dl", undefined, "recommendation");
            const rows = [
                ["Category", categoryNames[proposed.category] ?? proposed.category],
                ["Priority", availablePriorities[proposed.priority] ?? proposed.priority],
                ["Receiving team", teams[proposed.team] ?? proposed.team],
                ["Next action", proposed.nextAction],
                ["Team handoff", proposed.handoff],
                ["Signals", proposed.reason],
                ["Proposed reply", proposed.reply],
            ];
            for (const [label, item] of rows) {
                if (typeof item === "string" && item) {
                    const dd = el("dd");
                    if (label === "Priority" && availablePriorities[proposed.priority]) {
                        dd.append(priorityPill(proposed.priority));
                    } else {
                        dd.textContent = item;
                    }
                    summary.append(el("dt", label), dd);
                }
            }

            const draftActions = el("div", undefined, "button-row-left");
            const apply = action("Review & edit in form", () => {
                const fields = reviewForm.elements;
                if (Object.hasOwn(categoryNames, proposed.category)) fields.category.value = proposed.category;
                if (Object.hasOwn(availablePriorities, proposed.priority)) fields.priority.value = proposed.priority;
                if (Object.hasOwn(teams, proposed.team)) fields.team.value = proposed.team;
                if (typeof proposed.nextAction === "string") {
                    fields.nextAction.value = proposed.nextAction.slice(0, fields.nextAction.maxLength);
                }
                if (typeof proposed.handoff === "string") {
                    fields.handoff.value = proposed.handoff.slice(0, fields.handoff.maxLength);
                }
                if (typeof proposed.reply === "string" && !replyBox.value.trim()) {
                    replyBox.value = proposed.reply.slice(0, replyBox.maxLength);
                }
                onBaselineSet({
                    category: fields.category.value,
                    priority: fields.priority.value,
                    team: fields.team.value,
                    nextAction: fields.nextAction.value,
                    handoff: fields.handoff.value,
                });
                result.textContent = "Loaded into the triage form below. Correct any field if needed, then click Approve & assign to team.";
                fields.priority.focus();
            }, "primary");
            draftActions.append(apply);
            draftArea.append(summary, draftActions);
        } catch {
            result.textContent = "The AI assistant couldn’t prepare a suggestion. Continue with manual triage below.";
        } finally {
            generate.disabled = false;
        }
    }

    panel.append(header, hint, controls, result, draftArea);

    if (request.review.status === "new" && !request.review.team) {
        queueMicrotask(() => {
            if (panel.isConnected) runSuggestion();
        });
    } else if (isAssistantOffline()) {
        result.textContent = "AI assistant is offline. Use manual triage below if changes are needed.";
    }

    return panel;
}

function manualReview(request, onSave) {
    const { review } = request;
    const form = el("form", undefined, "review-form");
    form.setAttribute("aria-label", "Review and approve routing");

    let aiBaseline = null;
    const provenanceBanner = el("p", "Manual routing (edit fields directly or load an AI suggestion above).", "triage-status");

    const grid = el("div", undefined, "review-fields");
    grid.append(
        labeled("Category", selector("category", categoryNames, review.category, "Choose category")),
        labeled("Priority", selector("priority", availablePriorities, review.priority, "Choose priority")),
        labeled("Receiving team", selector("team", teams, review.team, "Unassigned")),
        labeled("Status", selector("status", statuses, review.status)),
    );

    const nextAction = el("input");
    nextAction.type = "text";
    nextAction.name = "nextAction";
    nextAction.value = review.nextAction || "";
    nextAction.maxLength = 180;
    nextAction.placeholder = "e.g. Inspect AP on 2nd floor of Neelkanth hostel near Room 217";

    const handoff = el("textarea");
    handoff.name = "handoff";
    handoff.value = review.handoff || "";
    handoff.maxLength = 800;
    handoff.rows = 3;
    handoff.placeholder = "Tell the receiving team exactly what to check, verify, or do.";

    function refreshCorrectionStatus() {
        if (!aiBaseline) {
            provenanceBanner.textContent = "Manual routing (no AI draft loaded — complete fields and approve).";
            provenanceBanner.className = "triage-status";
            return;
        }
        const changed = computeCorrections(aiBaseline, form.elements);
        if (changed.length) {
            provenanceBanner.textContent = `AI draft reviewed — corrected by staff: ${changed.join(", ")}.`;
            provenanceBanner.className = "triage-status triage-corrected";
        } else {
            provenanceBanner.textContent = "AI draft loaded — review each field and correct anything inaccurate before approving.";
            provenanceBanner.className = "triage-status triage-loaded";
        }
    }

    form.addEventListener("input", refreshCorrectionStatus);
    form.addEventListener("change", refreshCorrectionStatus);

    const buttons = el("div", undefined, "button-row-left");
    const approveBtn = submitButton("Approve & assign to team", "primary");
    approveBtn.dataset.intent = "assign";
    const saveDraftBtn = action("Save status / draft", () => {
        submitForm("save");
    }, "secondary-action");
    buttons.append(approveBtn, saveDraftBtn);

    function submitForm(intent) {
        const raw = Object.fromEntries(new FormData(form));
        const corrections = aiBaseline ? computeCorrections(aiBaseline, form.elements) : [];
        let triageSource = review.triageSource || "manual";
        if (aiBaseline) {
            triageSource = corrections.length ? "ai-corrected" : "ai-accepted";
        } else {
            triageSource = "manual";
        }
        const nextStatus = intent === "assign" && raw.status === "new" ? "assigned" : raw.status;
        onSave({
            ...raw,
            status: nextStatus,
            triageSource,
            corrections,
        }, intent);
    }

    form.append(
        el("h3", "Review, correct & approve routing"),
        provenanceBanner,
        grid,
        labeled("Next action", nextAction),
        labeled("Team handoff (what the receiving team should do)", handoff),
        buttons,
    );

    form.addEventListener("submit", event => {
        event.preventDefault();
        submitForm("assign");
    });

    return {
        form,
        setBaseline(baseline) {
            aiBaseline = baseline;
            refreshCorrectionStatus();
        },
    };
}

function updateComposer(onSend, readFiles) {
    const form = el("form", undefined, "reply-form");
    const reply = el("textarea");
    reply.name = "reply";
    reply.maxLength = 1200;
    reply.rows = 3;
    reply.required = true;
    reply.placeholder = "Tell the student what happens next.";

    const fileInput = document.createElement("input");
    fileInput.type = "file";
    fileInput.name = "replyAttachments";
    fileInput.multiple = true;
    fileInput.accept = "image/*,.pdf,.txt,.log,.csv,.doc,.docx";
    const fileError = el("p", "", "error");

    form.append(
        labeled("Reply to student", reply),
        labeled("Attach file (optional, max 3 files, 500 KB each)", fileInput),
        fileError,
        submitButton("Send update"),
    );

    form.addEventListener("submit", async event => {
        event.preventDefault();
        fileError.textContent = "";
        const text = reply.value.trim();
        if (!text) return;
        try {
            const attachments = fileInput.files?.length ? await readFiles(fileInput.files) : [];
            onSend(text, attachments);
        } catch (err) {
            fileError.textContent = err.message || "Attachment could not be read.";
        }
    });
    return { form, reply };
}

function history(updates) {
    const section = el("section", undefined, "thread");
    section.append(el("h3", "Student updates"));
    if (!updates.length) {
        section.append(el("p", "No updates have been sent yet.", "muted"));
    }
    for (const update of updates) {
        const article = el("article", undefined, "update");
        article.append(el("p", update.author + " · " + when(update.at), "row-meta"), el("p", update.text, "original"));
        const attachmentsEl = renderAttachments(update.attachments);
        if (attachmentsEl) article.append(attachmentsEl);
        section.append(article);
    }
    return section;
}

export function renderTicket(container, request, peers, staff, onSave, onSend, readFiles) {
    container.replaceChildren();
    if (!request) {
        container.append(el("p", "Select a request to see its details.", "empty"));
        return;
    }

    const cap = el("header", undefined, "ticket-head");
    const metadata = el("div", undefined, "ticket-meta");
    metadata.append(el("span", request.id), statusPill(request.review.status));
    if (staff && request.review.priority) {
        metadata.append(priorityPill(request.review.priority));
    }
    if (request.review.category && categoryNames[request.review.category]) {
        metadata.append(el("span", categoryNames[request.review.category], "pill"));
    }
    cap.append(
        metadata,
        el("h2", request.subject),
        el("p", request.sender + " · " + request.channel + " · " + when(request.receivedAt), "muted"),
    );
    container.append(cap);

    if (staff) {
        const savedCard = renderSavedAssignment(request, nextStatus => {
            onSave({
                category: request.review.category,
                priority: request.review.priority,
                team: request.review.team,
                nextAction: request.review.nextAction,
                handoff: request.review.handoff,
                status: nextStatus,
                triageSource: request.review.triageSource || "manual",
                corrections: request.review.corrections || [],
            }, "status");
        });
        if (savedCard) container.append(savedCard);
    } else {
        container.append(renderStatusProgressBar(request.review.status));
        if (request.review.team) {
            container.append(el("p", "Assigned to " + (teams[request.review.team] ?? request.review.team), "owner"));
        }
    }

    container.append(renderResponseTracker(request, staff));

    const original = el("section", undefined, "request-body");
    original.append(el("h3", "Original report"));
    if (request.location) original.append(el("p", "Location: " + request.location, "location"));
    if (staff) {
        const related = findRelatedRequests(request, peers);
        if (related.length) {
            original.append(
                el(
                    "p",
                    `Repeat / related reports from the same location: ${related.map(r => `${r.id} (${r.sender})`).join(", ")}`,
                    "repeat-alert",
                ),
            );
        }
    }
    original.append(el("p", request.text, "original"));
    const originalAttachments = renderAttachments(request.attachments);
    if (originalAttachments) original.append(originalAttachments);
    container.append(original);

    if (staff) {
        const reviewControl = manualReview(request, onSave);
        const composer = updateComposer(onSend, readFiles);
        container.append(
            assistant(request, peers, reviewControl.form, composer.reply, reviewControl.setBaseline),
            reviewControl.form,
            composer.form,
        );
    }

    container.append(history(request.review.updates));
}
