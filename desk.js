import {
    allAccounts, allRequests, availablePriorities, createAccountRemote, readSeed,
    saveReviewRemote, sendUpdateRemote, statuses, submitRequestRemote, syncFromBackend, teams,
} from "./store.js";
import {
    el, options, renderList, renderMetricsBar, renderStaffProgress, renderStudentProfile, renderTicket,
} from "./view.js";
import { isAssistantOffline, setAssistantOffline } from "./ai.js";

const MAX_ATTACHMENTS = 3;
const MAX_ATTACHMENT_BYTES = 500 * 1024;

const GENDER_TO_THEME = {
    Male: "male",
    Female: "female",
    "Prefer not to say": "default",
};

const GENDER_THEME_NAMES = {
    Male: "Blue theme",
    Female: "Pink theme",
    "Prefer not to say": "Classic theme",
};

const byId = id => document.getElementById(id);
const screen = {
    signin: byId("signin"),
    tabSignin: byId("tab-signin"),
    tabSignup: byId("tab-signup"),
    signinForm: byId("signin-form"),
    signupForm: byId("signup-form"),
    picker: byId("account-picker"),
    signinGender: byId("signin-gender"),
    signinRolePreview: byId("signin-role-preview"),
    signupName: byId("signup-name"),
    signupGender: byId("signup-gender"),
    signupHostel: byId("signup-hostel"),
    signupTeam: byId("signup-team"),
    signupEmail: byId("signup-email"),
    signupStudentFields: byId("signup-student-fields"),
    signupStaffFields: byId("signup-staff-fields"),
    signupAccessNote: byId("signup-access-note"),
    signupError: byId("signup-error"),
    workspace: byId("workspace"),
    main: byId("main"),
    title: byId("page-title"),
    description: byId("page-description"),
    name: byId("account-name"),
    role: byId("account-role"),
    meta: byId("account-meta"),
    notice: byId("notice"),
    metricsBar: byId("metrics-bar"),
    rolePanel: byId("role-panel"),
    filtersBar: byId("filters-bar"),
    deskGrid: byId("desk-grid"),
    query: byId("query"),
    status: byId("status-filter"),
    priority: byId("priority-filter"),
    team: byId("team-filter"),
    priorityField: byId("priority-field"),
    teamField: byId("team-field"),
    count: byId("request-count"),
    list: byId("request-list"),
    ticket: byId("ticket"),
    intake: byId("intake"),
    form: byId("intake-form"),
    intakeTitle: byId("intake-title"),
    intakeError: byId("intake-error"),
    reporter: byId("reporter-field"),
    submit: byId("submit-intake"),
    intakeAttachments: byId("intake-attachments"),
    intakeFileList: byId("intake-file-list"),
    newButton: byId("new-request"),
    intakeNav: byId("intake-nav"),
    requestsNav: byId("requests-nav"),
    studentProfileNav: byId("student-profile-nav"),
    assignmentsNav: byId("assignments-nav"),
    progressNav: byId("progress-nav"),
    myTeamNav: byId("my-team-nav"),
    aiToggle: byId("ai-toggle"),
    a11yToggle: byId("a11y-toggle"),
};

const state = {
    actor: null,
    selected: null,
    seed: [],
    seedError: false,
    viewMode: "requests",
    progressStage: "all",
    pendingAttachments: [],
};
const sessionKey = "campus-helpdesk-demo-account";
const genderSessionKey = "campus-helpdesk-selected-gender";
const a11yKey = "campus-helpdesk-high-contrast";
const isStaff = () => state.actor?.role === "Staff";

const ROLE_ACCESS_SUMMARIES = {
    Student: "Student access: Submit requests with attachments, track status on your profile, and read helpdesk replies.",
    Staff: "Staff access: Triage requests with AI, monitor assigned work progress, update student report status, and manage SLAs.",
};

function applyThemeForGender(gender) {
    const theme = GENDER_TO_THEME[gender] || "default";
    if (theme === "default") {
        delete document.body.dataset.theme;
    } else {
        document.body.dataset.theme = theme;
    }
    try {
        sessionStorage.setItem(genderSessionKey, gender || "Prefer not to say");
    } catch {
        // Ignore storage restrictions
    }
}

function populateAccounts(selectId) {
    const list = allAccounts();
    options(screen.picker, Object.fromEntries(list.map(account => [account.id, account.label])));
    if (selectId && list.some(a => a.id === selectId)) {
        screen.picker.value = selectId;
    }
    const chosen = list.find(a => a.id === screen.picker.value);
    if (chosen?.gender && GENDER_TO_THEME[chosen.gender]) {
        screen.signinGender.value = chosen.gender;
        applyThemeForGender(chosen.gender);
    }
    updateSigninPreview();
}

function updateSigninPreview() {
    const selected = allAccounts().find(a => a.id === screen.picker.value);
    if (!selected) {
        screen.signinRolePreview.textContent = "";
        return;
    }
    const base = ROLE_ACCESS_SUMMARIES[selected.role] ?? "";
    const themeLabel = GENDER_THEME_NAMES[screen.signinGender.value] || "Classic theme";
    const extra = selected.role === "Staff" && selected.team && teams[selected.team]
        ? ` Team: ${teams[selected.team]}. Theme: ${themeLabel}.`
        : (selected.hostelOrRoll ? ` Profile: ${selected.hostelOrRoll}. Theme: ${themeLabel}.` : ` Theme: ${themeLabel}.`);
    screen.signinRolePreview.textContent = base + extra;
}

function setAuthTab(tab) {
    const isSignin = tab === "signin";
    screen.tabSignin.setAttribute("aria-selected", String(isSignin));
    screen.tabSignup.setAttribute("aria-selected", String(!isSignin));
    screen.signinForm.hidden = !isSignin;
    screen.signupForm.hidden = isSignin;
    screen.signupError.textContent = "";
    if (!isSignin) {
        updateSignupRoleFields();
        applyThemeForGender(screen.signupGender.value);
    } else {
        applyThemeForGender(screen.signinGender.value);
    }
}

function selectedSignupRole() {
    return screen.signupForm.querySelector('input[name="role"]:checked')?.value || "Student";
}

function updateSignupRoleFields() {
    const role = selectedSignupRole();
    const staff = role === "Staff";
    screen.signupStudentFields.hidden = staff;
    screen.signupStaffFields.hidden = !staff;
    const themeLabel = GENDER_THEME_NAMES[screen.signupGender.value] || "Classic theme";
    screen.signupAccessNote.textContent = `${ROLE_ACCESS_SUMMARIES[role]} (${themeLabel})`;
}

options(screen.signupTeam, teams, "Helpdesk coordinator (all teams)");
options(screen.status, statuses, "All statuses");
options(screen.priority, availablePriorities, "All priorities");
options(screen.team, teams, "All teams");
populateAccounts();
updateSignupRoleFields();

function applyA11yPreference(enabled) {
    document.body.classList.toggle("high-contrast", enabled);
    screen.a11yToggle.setAttribute("aria-pressed", String(enabled));
    screen.a11yToggle.textContent = enabled ? "High contrast text: On" : "High contrast text: Off";
    try {
        localStorage.setItem(a11yKey, enabled ? "1" : "0");
    } catch {
        // Ignore storage restrictions
    }
}

try {
    applyA11yPreference(localStorage.getItem(a11yKey) === "1");
} catch {
    applyA11yPreference(false);
}

function announce(message) {
    screen.notice.textContent = message;
}

function select(id) {
    state.selected = id;
    render();
    screen.list.querySelector('[data-id="' + CSS.escape(id) + '"]')?.focus();
}

function resetFilters() {
    screen.query.value = "";
    screen.status.value = "";
    screen.priority.value = "";
    screen.team.value = "";
}

function readSingleFile(file) {
    return new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve({
            id: crypto.randomUUID().slice(0, 8),
            name: file.name,
            type: file.type || "application/octet-stream",
            size: file.size,
            dataUrl: String(reader.result || ""),
        });
        reader.onerror = () => reject(new Error(`Could not read ${file.name}.`));
        reader.readAsDataURL(file);
    });
}

async function readAttachmentFiles(fileList) {
    const files = Array.from(fileList || []);
    if (files.length > MAX_ATTACHMENTS) {
        throw new Error(`Attach at most ${MAX_ATTACHMENTS} files per message.`);
    }
    for (const file of files) {
        if (file.size > MAX_ATTACHMENT_BYTES) {
            throw new Error(`"${file.name}" exceeds the 500 KB per-file limit.`);
        }
    }
    return Promise.all(files.map(readSingleFile));
}

function renderPendingAttachments() {
    screen.intakeFileList.replaceChildren();
    for (const file of state.pendingAttachments) {
        const chip = el("span", `${file.name} (${Math.max(1, Math.round(file.size / 1024))} KB)`, "file-chip");
        const remove = el("button", "×", "file-chip-remove");
        remove.type = "button";
        remove.setAttribute("aria-label", `Remove ${file.name}`);
        remove.addEventListener("click", () => {
            state.pendingAttachments = state.pendingAttachments.filter(item => item.id !== file.id);
            renderPendingAttachments();
        });
        chip.append(remove);
        screen.intakeFileList.append(chip);
    }
}

function setNavView(mode) {
    state.viewMode = mode;
    [
        screen.requestsNav,
        screen.studentProfileNav,
        screen.assignmentsNav,
        screen.progressNav,
        screen.myTeamNav,
    ].forEach(btn => btn?.removeAttribute("aria-current"));

    if (mode === "assignments") screen.assignmentsNav.setAttribute("aria-current", "page");
    else if (mode === "progress") screen.progressNav.setAttribute("aria-current", "page");
    else if (mode === "my-team") screen.myTeamNav.setAttribute("aria-current", "page");
    else if (mode === "student-profile") screen.studentProfileNav.setAttribute("aria-current", "page");
    else screen.requestsNav.setAttribute("aria-current", "page");

    const panelMode = mode === "student-profile" || mode === "progress";
    screen.rolePanel.hidden = !panelMode;
    screen.filtersBar.hidden = panelMode;
    screen.deskGrid.hidden = panelMode;

    if (isStaff()) {
        if (mode === "assignments") {
            screen.title.textContent = "Saved assignments";
            screen.description.textContent = "Open any routed assignment to view the receiving team, SLA response times, and expected actions.";
        } else if (mode === "progress") {
            screen.title.textContent = "Assigned work progress";
            screen.description.textContent = "Monitor assigned work across teams and update report statuses for students.";
        } else if (mode === "my-team") {
            const teamLabel = teams[state.actor?.team] ?? "My team";
            screen.title.textContent = `${teamLabel} queue`;
            screen.description.textContent = `Requests assigned to ${teamLabel} with handoff instructions and SLA tracking.`;
        } else {
            screen.title.textContent = "Service desk";
            screen.description.textContent = "Read, review AI suggestions, adjust routing, track response times, and update student report statuses.";
        }
    } else if (mode === "student-profile") {
        screen.title.textContent = "Profile & report status";
        screen.description.textContent = "View your student profile and follow live progress on every report you submitted.";
    } else {
        screen.title.textContent = "My requests";
        screen.description.textContent = "Report a campus issue, attach screenshots or documents, and follow response times.";
    }
}

async function runWrite(actionFn, notice) {
    try {
        await actionFn();
    } catch (err) {
        announce(err?.message || "The change could not be saved.");
        return false;
    }
    render();
    announce(notice);
    return true;
}

function updateAiButton() {
    const offline = isAssistantOffline();
    screen.aiToggle.textContent = offline ? "AI assistant: Unavailable" : "AI assistant: Online";
    screen.aiToggle.setAttribute("aria-pressed", String(offline));
    screen.aiToggle.classList.toggle("is-offline", offline);
}

function studentOwnsRequest(request, actor) {
    if (request.studentId && request.studentId === actor.id) return true;
    return request.role !== "Staff" && request.sender.toLowerCase() === actor.name.toLowerCase();
}

function render() {
    if (!state.actor) return;
    const staff = isStaff();
    const owned = allRequests(state.seed).filter(request => staff || studentOwnsRequest(request, state.actor));
    if (staff) {
        renderMetricsBar(screen.metricsBar, owned);
    }

    if (!staff && state.viewMode === "student-profile") {
        renderStudentProfile(screen.rolePanel, state.actor, owned, requestId => {
            state.selected = requestId;
            setNavView("requests");
            render();
        });
        return;
    }

    if (staff && state.viewMode === "progress") {
        renderStaffProgress(
            screen.rolePanel,
            owned,
            state.progressStage,
            stage => {
                state.progressStage = stage;
                render();
            },
            requestId => {
                state.selected = requestId;
                setNavView("requests");
                render();
            },
            (request, nextStatus) => {
                runWrite(
                    () => saveReviewRemote(request.id, {
                        category: request.review.category,
                        priority: request.review.priority,
                        team: request.review.team,
                        nextAction: request.review.nextAction,
                        handoff: request.review.handoff,
                        status: nextStatus,
                        triageSource: request.review.triageSource || "manual",
                        corrections: request.review.corrections || [],
                    }, state.actor),
                    `${request.id} status updated to ${statuses[nextStatus] ?? nextStatus} for the student.`,
                );
            },
        );
        return;
    }

    const query = screen.query.value.trim().toLowerCase();
    const visible = owned.filter(request => {
        if (staff && state.viewMode === "assignments" && !(request.review.team && request.review.handoff)) {
            return false;
        }
        if (staff && state.viewMode === "my-team" && state.actor?.team && request.review.team !== state.actor.team) {
            return false;
        }
        const searchable = [
            request.id,
            request.subject,
            request.location,
            request.text,
            request.review.handoff,
            request.review.nextAction,
            ...(request.attachments || []).map(a => a.name),
            staff ? request.sender : "",
            staff && request.review.team ? (teams[request.review.team] ?? "") : "",
        ].join(" ").toLowerCase();

        return searchable.includes(query)
            && (!screen.status.value || request.review.status === screen.status.value)
            && (!staff || !screen.priority.value || request.review.priority === screen.priority.value)
            && (!staff || !screen.team.value || request.review.team === screen.team.value);
    });
    const selected = visible.find(request => request.id === state.selected) ?? visible[0];
    state.selected = selected?.id ?? null;
    const unitLabel = state.viewMode === "assignments" || state.viewMode === "my-team" ? " assignments" : " requests";
    screen.count.textContent = visible.length + " of " + owned.length + unitLabel;
    renderList(screen.list, visible, state.selected, staff, select);
    renderTicket(screen.ticket, selected, owned, staff, (changes, intent) => {
        changes.handoff = String(changes.handoff || "").trim();
        changes.nextAction = String(changes.nextAction || "").trim();
        if ((intent === "assign" || changes.status === "assigned") && (!changes.team || !changes.handoff)) {
            announce("Choose a receiving team and write clear handoff instructions before approving routing.");
            return;
        }
        const message = intent === "assign"
            ? `Assignment saved and routed to ${teams[changes.team] ?? changes.team}.`
            : (intent === "status"
                ? `Report status updated to ${statuses[changes.status] ?? changes.status} for the student.`
                : "Triage draft saved.");
        runWrite(() => saveReviewRemote(selected.id, changes, state.actor), message);
    }, (text, attachments = []) => {
        runWrite(() => sendUpdateRemote(selected.id, text, state.actor, attachments), "Update sent to the student.");
    }, readAttachmentFiles);
}

function openWorkspace(account, chosenGender) {
    const activeGender = chosenGender || account.gender || sessionStorage.getItem(genderSessionKey) || "Prefer not to say";
    applyThemeForGender(activeGender);
    state.actor = { ...account, gender: activeGender };
    state.selected = null;
    screen.signin.hidden = true;
    screen.workspace.hidden = false;
    screen.name.textContent = account.name;
    const staff = isStaff();
    const teamLabel = staff && account.team && teams[account.team] ? teams[account.team] : "";
    screen.role.textContent = staff ? (teamLabel ? `Staff · ${teamLabel}` : "Helpdesk staff") : "Student";
    screen.meta.textContent = staff
        ? (account.email || "Full triage, routing & SLA access")
        : ([account.hostelOrRoll, account.email].filter(Boolean).join(" · ") || "Student self-service portal");

    screen.main.setAttribute("aria-label", staff ? "Staff service desk workspace" : "Student helpdesk portal");
    screen.studentProfileNav.hidden = staff;
    screen.assignmentsNav.hidden = !staff;
    screen.progressNav.hidden = !staff;
    screen.myTeamNav.hidden = !(staff && teamLabel);
    if (teamLabel) {
        screen.myTeamNav.textContent = `${teamLabel} queue`;
    }
    screen.metricsBar.hidden = !staff;
    screen.priorityField.hidden = !staff;
    screen.teamField.hidden = !staff;
    screen.aiToggle.hidden = !staff;
    updateAiButton();

    screen.requestsNav.textContent = staff ? "All requests" : "My requests";
    setNavView("requests");

    const action = staff ? "Log a message" : "New request";
    screen.newButton.textContent = action;
    screen.intakeNav.textContent = action;
    resetFilters();
    render();
    announce(state.seedError ? "Sample requests could not be loaded." : `Signed in as ${account.name} (${account.role}).`);
}

function openIntake() {
    const staff = isStaff();
    screen.form.reset();
    state.pendingAttachments = [];
    renderPendingAttachments();
    screen.intakeError.textContent = "";
    screen.reporter.hidden = !staff;
    screen.form.elements.reporter.required = staff;
    screen.intakeTitle.textContent = staff ? "Log a message" : "New request";
    screen.submit.textContent = staff ? "Add to service desk" : "Submit request";
    screen.intake.showModal();
}

screen.tabSignin.addEventListener("click", () => setAuthTab("signin"));
screen.tabSignup.addEventListener("click", () => setAuthTab("signup"));
[screen.tabSignin, screen.tabSignup].forEach(tab => {
    tab.addEventListener("keydown", event => {
        if (event.key === "ArrowRight" || event.key === "ArrowLeft") {
            const next = tab === screen.tabSignin ? screen.tabSignup : screen.tabSignin;
            setAuthTab(next === screen.tabSignin ? "signin" : "signup");
            next.focus();
        }
    });
});

screen.picker.addEventListener("change", () => {
    const chosen = allAccounts().find(a => a.id === screen.picker.value);
    if (chosen?.gender && GENDER_TO_THEME[chosen.gender]) {
        screen.signinGender.value = chosen.gender;
        applyThemeForGender(chosen.gender);
    }
    updateSigninPreview();
});

screen.signinGender.addEventListener("change", () => {
    applyThemeForGender(screen.signinGender.value);
    updateSigninPreview();
});

screen.signupGender.addEventListener("change", () => {
    applyThemeForGender(screen.signupGender.value);
    updateSignupRoleFields();
});

screen.signupForm.addEventListener("change", event => {
    if (event.target?.name === "role") {
        updateSignupRoleFields();
    }
});

screen.signinForm.addEventListener("submit", event => {
    event.preventDefault();
    const account = allAccounts().find(item => item.id === screen.picker.value);
    if (!account) return;
    const gender = screen.signinGender.value;
    sessionStorage.setItem(sessionKey, account.id);
    openWorkspace(account, gender);
});

screen.signupForm.addEventListener("submit", async event => {
    event.preventDefault();
    screen.signupError.textContent = "";
    const role = selectedSignupRole();
    const gender = screen.signupGender.value;
    try {
        const account = await createAccountRemote({
            name: screen.signupName.value,
            role,
            gender,
            email: screen.signupEmail.value,
            hostelOrRoll: screen.signupHostel.value,
            team: role === "Staff" ? screen.signupTeam.value : "",
        });
        screen.signupForm.reset();
        screen.signupGender.value = gender;
        updateSignupRoleFields();
        populateAccounts(account.id);
        setAuthTab("signin");
        sessionStorage.setItem(sessionKey, account.id);
        openWorkspace(account, gender);
    } catch (err) {
        screen.signupError.textContent = err.message || "Could not create account.";
    }
});

byId("signout").addEventListener("click", () => {
    sessionStorage.removeItem(sessionKey);
    state.actor = null;
    state.selected = null;
    screen.ticket.replaceChildren();
    screen.list.replaceChildren();
    screen.metricsBar.replaceChildren();
    screen.rolePanel.replaceChildren();
    screen.workspace.hidden = true;
    screen.signin.hidden = false;
    populateAccounts();
    setAuthTab("signin");
    screen.picker.focus();
});

screen.a11yToggle.addEventListener("click", () => {
    const next = !document.body.classList.contains("high-contrast");
    applyA11yPreference(next);
    announce(next ? "High contrast and larger readable text enabled." : "Standard visual contrast restored.");
});

screen.requestsNav.addEventListener("click", () => {
    setNavView("requests");
    resetFilters();
    render();
});
screen.studentProfileNav.addEventListener("click", () => {
    setNavView("student-profile");
    render();
});
screen.assignmentsNav.addEventListener("click", () => {
    setNavView("assignments");
    resetFilters();
    render();
});
screen.progressNav.addEventListener("click", () => {
    setNavView("progress");
    render();
});
screen.myTeamNav.addEventListener("click", () => {
    setNavView("my-team");
    resetFilters();
    if (state.actor?.team) {
        screen.team.value = state.actor.team;
    }
    render();
});
screen.aiToggle.addEventListener("click", () => {
    setAssistantOffline(!isAssistantOffline());
    updateAiButton();
    render();
    announce(isAssistantOffline()
        ? "AI assistant set to unavailable. Staff can route requests manually."
        : "AI assistant is back online.");
});
byId("close-intake").addEventListener("click", () => screen.intake.close());
screen.intakeNav.addEventListener("click", openIntake);
screen.newButton.addEventListener("click", openIntake);

screen.intakeAttachments.addEventListener("change", async () => {
    screen.intakeError.textContent = "";
    try {
        const added = await readAttachmentFiles(screen.intakeAttachments.files);
        const combined = [...state.pendingAttachments, ...added];
        if (combined.length > MAX_ATTACHMENTS) {
            throw new Error(`Attach at most ${MAX_ATTACHMENTS} files per request.`);
        }
        state.pendingAttachments = combined;
        screen.intakeAttachments.value = "";
        renderPendingAttachments();
    } catch (err) {
        screen.intakeError.textContent = err.message || "Attachment could not be added.";
        screen.intakeAttachments.value = "";
    }
});

screen.form.addEventListener("submit", async event => {
    event.preventDefault();
    const fields = new FormData(screen.form);
    const value = key => String(fields.get(key) || "").trim();
    const values = {
        reporter: value("reporter"),
        subject: value("subject"),
        location: value("location"),
        text: value("message"),
        attachments: state.pendingAttachments,
    };
    if (!values.subject || !values.text || (isStaff() && !values.reporter)) {
        screen.intakeError.textContent = "Enter the required details before submitting.";
        return;
    }
    try {
        state.selected = await submitRequestRemote(values, state.actor);
    } catch (err) {
        screen.intakeError.textContent = err.message || "The request could not be saved.";
        return;
    }
    state.pendingAttachments = [];
    screen.intake.close();
    setNavView("requests");
    resetFilters();
    render();
    announce("Request saved as " + state.selected + ".");
});
screen.query.addEventListener("input", render);
screen.status.addEventListener("change", render);
screen.priority.addEventListener("change", render);
screen.team.addEventListener("change", render);
window.addEventListener("storage", event => {
    if (event.key === "campus-helpdesk-workspace-v2") {
        populateAccounts();
        render();
    }
});
window.setInterval(() => {
    if (state.actor && isStaff()) {
        const owned = allRequests(state.seed);
        renderMetricsBar(screen.metricsBar, owned);
    }
}, 30_000);

// Initialize from persistent backend first (falls back cleanly to static seed + localStorage)
const backendSynced = await syncFromBackend();
populateAccounts();
const signedIn = allAccounts().find(account => account.id === sessionStorage.getItem(sessionKey));
if (signedIn) {
    openWorkspace(signedIn, sessionStorage.getItem(genderSessionKey) || signedIn.gender);
}
if (!backendSynced) {
    try {
        state.seed = await readSeed();
        render();
    } catch {
        state.seedError = true;
        if (state.actor) announce("Sample requests could not be loaded.");
    }
} else {
    render();
}
