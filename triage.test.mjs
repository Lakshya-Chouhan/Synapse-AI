import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { analyzeTriage } from "../triage-engine.js";
import { createServer } from "../server.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const messagesPath = path.resolve(__dirname, "..", "messages.json");
const messages = JSON.parse(await fs.readFile(messagesPath, "utf8"));
const byId = Object.fromEntries(messages.map(m => [m.id, m]));

test("every sample message gets a valid category, priority, team, and non-vague handoff", () => {
    assert.equal(messages.length, 40);
    for (const msg of messages) {
        const subject = msg.text.split(/\r?\n/, 1)[0].trim().slice(0, 78);
        const result = analyzeTriage({ id: msg.id, subject, text: msg.text, peers: messages });
        assert.ok(result.category, `${msg.id} missing category`);
        assert.ok(["high", "medium", "low"].includes(result.priority), `${msg.id} invalid priority: ${result.priority}`);
        assert.ok(result.team, `${msg.id} missing team`);
        assert.ok(result.nextAction && result.nextAction.length >= 15, `${msg.id} vague nextAction`);
        assert.ok(result.handoff && result.handoff.length >= 30, `${msg.id} vague handoff`);
        assert.notEqual(result.handoff.trim(), subject.trim(), `${msg.id} handoff simply repeats subject`);
    }
});

test("detects true safety/medical/exam emergencies as high priority", () => {
    for (const id of ["M05", "M09", "M17", "M27", "M36"]) {
        const msg = byId[id];
        const res = analyzeTriage({ id: msg.id, subject: msg.text.slice(0, 78), text: msg.text, peers: messages });
        assert.equal(res.priority, "high", `Expected ${id} to be high priority, got ${res.priority}`);
    }
    assert.equal(analyzeTriage({ text: byId.M05.text }).team, "safety");
    assert.match(analyzeTriage({ text: byId.M05.text }).handoff, /C204/);
    assert.match(analyzeTriage({ text: byId.M27.text }).handoff, /C207/);
    assert.equal(analyzeTriage({ text: byId.M09.text }).team, "exams");
});

test("avoids false-positive 'urgent' traps on M04 and M07", () => {
    const m04 = analyzeTriage({ id: "M04", text: byId.M04.text, peers: messages });
    assert.equal(m04.category, "network");
    assert.equal(m04.priority, "low");

    const m07 = analyzeTriage({ id: "M07", text: byId.M07.text, peers: messages });
    assert.equal(m07.category, "residence");
    assert.equal(m07.priority, "low");
});

test("handles Hinglish and mixed-case inputs accurately", () => {
    const m06 = analyzeTriage({ id: "M06", text: byId.M06.text, peers: messages });
    assert.equal(m06.category, "accounts");
    assert.equal(m06.priority, "medium");

    const m08 = analyzeTriage({ id: "M08", text: byId.M08.text, peers: messages });
    assert.equal(m08.category, "network");
    assert.equal(m08.priority, "medium");

    const m34 = analyzeTriage({ id: "M34", text: byId.M34.text, peers: messages });
    assert.equal(m34.category, "residence");
    assert.equal(m34.priority, "low");
});

test("detects duplicate/related incident clusters", () => {
    const m01 = analyzeTriage({ id: "M01", text: byId.M01.text, peers: messages });
    assert.ok(m01.relatedIds.includes("M02"));
    assert.ok(m01.relatedIds.includes("M03"));

    const m10 = analyzeTriage({ id: "M10", text: byId.M10.text, peers: messages });
    assert.ok(m10.relatedIds.includes("M11"));
    assert.ok(m10.relatedIds.includes("M12"));
});

test("HTTP server serves static files, seed JSON, and /api/triage", async (t) => {
    const server = createServer();
    await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
    t.after(() => server.close());

    const { port } = server.address();
    const base = `http://127.0.0.1:${port}`;

    const healthRes = await fetch(`${base}/api/health`);
    assert.equal(healthRes.status, 200);
    const health = await healthRes.json();
    assert.equal(health.ok, true);

    const seedRes = await fetch(`${base}/messages.json`);
    assert.equal(seedRes.status, 200);
    const seed = await seedRes.json();
    assert.equal(seed.length, 40);

    const aliasRes = await fetch(`${base}/data/messages.json`);
    assert.equal(aliasRes.status, 200);

    const triageRes = await fetch(`${base}/api/triage`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
            id: "REQ-TEST",
            subject: "Wi-Fi down in room 217",
            location: "Neelkanth Hostel, Room 217",
            text: "Cannot connect to wifi since morning, keeps saying no internet.",
            peers: messages,
        }),
    });
    assert.equal(triageRes.status, 200);
    const suggestion = await triageRes.json();
    assert.equal(suggestion.category, "network");
    assert.equal(suggestion.team, "network");
    assert.match(suggestion.handoff, /Neelkanth Hostel, Room 217/);

    const badRes = await fetch(`${base}/api/triage`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ subject: "Missing text" }),
    });
    assert.equal(badRes.status, 400);
});

test("end-to-end workflow: student submit -> AI suggest -> staff correct & approve -> manual fallback", async () => {
    const memoryStorage = new Map();
    globalThis.localStorage = {
        getItem: key => (memoryStorage.has(key) ? memoryStorage.get(key) : null),
        setItem: (key, val) => memoryStorage.set(key, String(val)),
        removeItem: key => memoryStorage.delete(key),
    };

    const { accounts, submitRequest, allRequests, saveReview } = await import("../store.js");
    const { suggestTriage, setAssistantOffline, isAssistantOffline } = await import("../ai.js");

    const student = accounts.find(a => a.id === "aman");
    const staff = accounts.find(a => a.id === "staff");

    // 1. Student submits a new request
    const reqId = submitRequest({
        reporter: "",
        subject: "Lab C204 Wi-Fi and practical workstation down",
        location: "Lab C204, ground floor",
        text: "Wi-Fi dropped in Lab C204 and the instructor workstation cannot reach the exam server ahead of our practical.",
    }, student);
    assert.match(reqId, /^REQ-/);

    const afterSubmit = allRequests(messages);
    const created = afterSubmit.find(r => r.id === reqId);
    assert.ok(created);
    assert.equal(created.sender, "Aman Verma");
    assert.equal(created.review.status, "new");

    // 2. Staff generates AI triage suggestion
    const suggestion = await suggestTriage({
        id: created.id,
        subject: created.subject,
        location: created.location,
        text: created.text,
        peers: afterSubmit,
    });
    assert.ok(suggestion);
    assert.equal(suggestion.category, "lab");
    assert.equal(suggestion.team, "labs");
    assert.match(suggestion.handoff, /Lab C204/);

    // 3. Staff reviews & corrects AI suggestion (reclassifies to network, escalates priority to high, refines handoff) and approves
    saveReview(created.id, {
        category: "network",
        priority: "high",
        team: "network",
        nextAction: "Check Lab C204 ceiling AP & switch uplink before practical.",
        handoff: suggestion.handoff + " Routed to Network Services to restore Wi-Fi and wired VLAN connectivity before practical starts.",
        status: "assigned",
        triageSource: "ai-corrected",
        corrections: ["Category", "Priority", "Team", "Next action", "Handoff"],
    }, staff);

    // 4. Open saved assignment and verify receiving team & expected work
    const saved = allRequests(messages).find(r => r.id === reqId);
    assert.equal(saved.review.status, "assigned");
    assert.equal(saved.review.team, "network");
    assert.equal(saved.review.priority, "high");
    assert.equal(saved.review.triageSource, "ai-corrected");
    assert.equal(saved.review.assignedBy, "Meghna Rao");
    assert.match(saved.review.handoff, /Network Services/);

    // 5. Verify AI unavailable -> returns null so staff can route manually
    setAssistantOffline(true);
    assert.equal(isAssistantOffline(), true);
    const offlineSuggestion = await suggestTriage({
        id: "M01",
        subject: messages[0].text.slice(0, 50),
        location: "",
        text: messages[0].text,
        peers: messages,
    });
    assert.equal(offlineSuggestion, null);

    saveReview("M01", {
        category: "network",
        priority: "medium",
        team: "network",
        nextAction: "Check 2nd floor AP near Neelkanth Hostel Room 217.",
        handoff: "Manual triage: inspect switch uplink and AP in Neelkanth Hostel 2nd floor (Room 217).",
        status: "assigned",
        triageSource: "manual",
        corrections: [],
    }, staff);

    const manualSaved = allRequests(messages).find(r => r.id === "M01");
    assert.equal(manualSaved.review.status, "assigned");
    assert.equal(manualSaved.review.team, "network");
    assert.equal(manualSaved.review.triageSource, "manual");
    setAssistantOffline(false);
});

test("room isolation prevents mixing up incidents from different rooms while flagging same-room repeats", async () => {
    const { findRelatedRequests } = await import("../triage-engine.js");
    const peers = [
        { id: "R1", sender: "Aman", subject: "Wifi down in room 217", text: "wifi down in Neelkanth hostel room 217 since 7:40" },
        { id: "R2", sender: "Sara", subject: "Wifi down in room 305", text: "wifi down in Neelkanth hostel room 305 since 7:40" },
        { id: "R3", sender: "Yash", subject: "Room 217 wifi issue", text: "Neelkanth hostel room 217 wifi nahi chal raha since 7:40" },
    ];
    const relatedToR1 = findRelatedRequests(peers[0], peers).map(r => r.id);
    assert.ok(relatedToR1.includes("R3"), "Same-room report R3 should match R1");
    assert.ok(!relatedToR1.includes("R2"), "Different-room report R2 (room 305) must NOT match R1 (room 217)");
});

test("Hinglish switching preserves room number and timing in handoff", () => {
    const res = analyzeTriage({
        subject: "Kamra 402 bijli issue",
        text: "Neelkanth hostel kamra 402 me kal raat se bijli nahi aa rahi, fan aur socket band hai.",
    });
    assert.equal(res.category, "residence");
    assert.equal(res.priority, "medium");
    assert.match(res.handoff, /402/);
    assert.match(res.handoff, /kal raat se/i);
});

test("attachments and response time SLA tracking work end-to-end", async () => {
    const memoryStorage = new Map();
    globalThis.localStorage = {
        getItem: key => (memoryStorage.has(key) ? memoryStorage.get(key) : null),
        setItem: (key, val) => memoryStorage.set(key, String(val)),
        removeItem: key => memoryStorage.delete(key),
    };

    const {
        accounts, submitRequest, allRequests, saveReview, sendUpdate,
        responseMetrics, computeDeskMetrics, formatDuration,
    } = await import("../store.js");

    const student = accounts.find(a => a.id === "sara");
    const staff = accounts.find(a => a.id === "staff");

    const reqId = submitRequest({
        reporter: "",
        subject: "Fee receipt portal error",
        location: "Student portal",
        text: "Fees portal pe receipt download button missing hai. Screenshot attached.",
        attachments: [{
            id: "att-1",
            name: "portal-error.png",
            type: "image/png",
            size: 2048,
            dataUrl: "data:image/png;base64,iVBORw0KGgo=",
        }],
    }, student);

    let req = allRequests(messages).find(r => r.id === reqId);
    assert.equal(req.attachments.length, 1);
    assert.equal(req.attachments[0].name, "portal-error.png");

    const suggestion = analyzeTriage({
        id: req.id,
        subject: req.subject,
        location: req.location,
        text: req.text,
        attachments: req.attachments,
    });
    assert.match(suggestion.handoff, /portal-error\.png/);

    saveReview(reqId, {
        category: "accounts",
        priority: "medium",
        team: "accounts",
        nextAction: "Check portal download button and send PDF receipt.",
        handoff: suggestion.handoff,
        status: "assigned",
    }, staff);

    sendUpdate(reqId, "Accounts Office is checking your receipt now.", staff, [{
        id: "att-2",
        name: "receipt-copy.pdf",
        type: "application/pdf",
        size: 4096,
        dataUrl: "data:application/pdf;base64,JVBERi0=",
    }]);

    req = allRequests(messages).find(r => r.id === reqId);
    assert.ok(req.review.assignedAt);
    assert.ok(req.review.firstResponseAt);
    assert.equal(req.review.updates[0].attachments[0].name, "receipt-copy.pdf");

    const metrics = responseMetrics(req);
    assert.ok(metrics.triageDurationMs !== null && metrics.triageDurationMs >= 0);
    assert.ok(metrics.firstResponseDurationMs !== null && metrics.firstResponseDurationMs >= 0);
    assert.equal(metrics.slaState, "on-track");

    saveReview(reqId, {
        category: "accounts",
        priority: "medium",
        team: "accounts",
        nextAction: "Check portal download button and send PDF receipt.",
        handoff: suggestion.handoff,
        status: "resolved",
    }, staff);

    req = allRequests(messages).find(r => r.id === reqId);
    const resolvedMetrics = responseMetrics(req);
    assert.ok(resolvedMetrics.resolutionDurationMs !== null && resolvedMetrics.resolutionDurationMs >= 0);
    assert.equal(resolvedMetrics.slaState, "met");

    // Seed future timestamp check (2027-01-12) never produces negative durations
    const seedMetrics = responseMetrics(allRequests(messages).find(r => r.id === "M01"));
    assert.equal(seedMetrics.elapsedSinceReportMs, 0);
    assert.equal(formatDuration(95_000), "1m");

    const deskMetrics = computeDeskMetrics(allRequests(messages));
    assert.equal(deskMetrics.total, 41);
    assert.equal(deskMetrics.resolvedCount, 1);
    assert.ok(deskMetrics.avgTriageMs !== null);
    assert.ok(deskMetrics.avgFirstResponseMs !== null);
});

test("account creation supports Student and Staff roles with distinct permissions", async () => {
    const memoryStorage = new Map();
    globalThis.localStorage = {
        getItem: key => (memoryStorage.has(key) ? memoryStorage.get(key) : null),
        setItem: (key, val) => memoryStorage.set(key, String(val)),
        removeItem: key => memoryStorage.delete(key),
    };

    const {
        allAccounts, createAccount, submitRequest, allRequests, saveReview, sendUpdate,
    } = await import("../store.js");

    const customStudent = createAccount({
        name: "Priya Sharma",
        role: "Student",
        hostelOrRoll: "23CS104 · Neelkanth Hostel",
        email: "priya@campus.edu",
    });
    assert.equal(customStudent.role, "Student");
    assert.equal(customStudent.hostelOrRoll, "23CS104 · Neelkanth Hostel");
    assert.match(customStudent.label, /Priya Sharma/);

    const customStaff = createAccount({
        name: "Rohan Mehta",
        role: "Staff",
        team: "network",
        email: "rohan@campus.edu",
    });
    assert.equal(customStaff.role, "Staff");
    assert.equal(customStaff.team, "network");
    assert.match(customStaff.label, /Network Services staff/);

    assert.throws(
        () => createAccount({ name: "Priya Sharma", role: "Student" }),
        /already exists/,
    );
    assert.throws(
        () => createAccount({ name: "A", role: "Student" }),
        /at least 2 characters/,
    );

    const accountsList = allAccounts();
    assert.ok(accountsList.some(a => a.id === customStudent.id));
    assert.ok(accountsList.some(a => a.id === customStaff.id));

    const reqId = submitRequest({
        reporter: "",
        subject: "Router blinking red in room 112",
        location: "Neelkanth Hostel Room 112",
        text: "Wi-Fi stopped working in room 112.",
    }, customStudent);

    // Student cannot call staff-only saveReview or sendUpdate
    assert.throws(
        () => saveReview(reqId, { category: "network", priority: "high", team: "network", handoff: "Check AP", status: "assigned" }, customStudent),
        /Only desk staff/,
    );
    assert.throws(
        () => sendUpdate(reqId, "Test", customStudent),
        /Only desk staff/,
    );

    // Staff account can triage and reply
    saveReview(reqId, {
        category: "network",
        priority: "medium",
        team: "network",
        nextAction: "Inspect Room 112 AP.",
        handoff: "Check power/uplink on Room 112 AP.",
        status: "assigned",
    }, customStaff);
    sendUpdate(reqId, "Network Services is inspecting Room 112.", customStaff);

    const saved = allRequests(messages).find(r => r.id === reqId);
    assert.equal(saved.sender, "Priya Sharma");
    assert.equal(saved.review.team, "network");
    assert.equal(saved.review.assignedBy, "Rohan Mehta");
    assert.equal(saved.review.updates.length, 1);
});

test("full-stack backend persists accounts, requests, status updates, and enforces role permissions", async (t) => {
    const os = await import("node:os");
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "campus-helpdesk-test-"));
    const dbPath = path.join(tmpDir, "db.json");
    const server = createServer({ dbPath });
    await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
    t.after(async () => {
        server.close();
        await fs.rm(tmpDir, { recursive: true, force: true });
    });

    const { port } = server.address();
    const base = `http://127.0.0.1:${port}`;

    // Verify HTML has 3-option gender selectors on login and no theme toggle in main dashboard
    const htmlRes = await fetch(`${base}/index.html`);
    assert.equal(htmlRes.status, 200);
    const html = await htmlRes.text();
    assert.ok(html.includes('id="signin-gender"'));
    assert.ok(html.includes('id="signup-gender"'));
    assert.ok(!html.includes("workspace-theme-picker"));
    assert.ok(html.includes('id="student-profile-nav"'));
    assert.ok(html.includes('id="progress-nav"'));

    // 1. Create custom Student (Female) and Staff (Male) accounts on backend
    const studentAccRes = await fetch(`${base}/api/accounts`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
            name: "Ananya Sen",
            role: "Student",
            gender: "Female",
            hostelOrRoll: "24EE109 · Kaveri Hostel",
            email: "ananya@campus.edu",
        }),
    });
    assert.equal(studentAccRes.status, 201);
    const { account: studentAcc } = await studentAccRes.json();
    assert.equal(studentAcc.gender, "Female");

    const staffAccRes = await fetch(`${base}/api/accounts`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
            name: "Vikram Nair",
            role: "Staff",
            gender: "Male",
            team: "facilities",
            email: "vikram@campus.edu",
        }),
    });
    assert.equal(staffAccRes.status, 201);
    const { account: staffAcc } = await staffAccRes.json();
    assert.equal(staffAcc.gender, "Male");
    assert.equal(staffAcc.team, "facilities");

    // 2. Student submits a request with an attachment
    const createReqRes = await fetch(`${base}/api/requests`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
            actorId: studentAcc.id,
            subject: "Kaveri hostel ceiling fan noisy",
            location: "Kaveri Hostel Room 204",
            text: "Ceiling fan wobbles loudly since morning.",
            attachments: [{ id: "a1", name: "fan.png", type: "image/png", size: 512, dataUrl: "data:image/png;base64,AA==" }],
        }),
    });
    assert.equal(createReqRes.status, 201);
    const { request: createdReq } = await createReqRes.json();
    assert.equal(createdReq.studentId, studentAcc.id);
    assert.equal(createdReq.attachments.length, 1);

    // 3. Student is forbidden (403) from calling staff review or update endpoints
    const forbiddenRes = await fetch(`${base}/api/requests/${createdReq.id}/review`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ actorId: studentAcc.id, changes: { status: "resolved" } }),
    });
    assert.equal(forbiddenRes.status, 403);

    // 4. Staff assigns and updates progress: assigned -> active -> resolved, plus sends student update
    const assignRes = await fetch(`${base}/api/requests/${createdReq.id}/review`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
            actorId: staffAcc.id,
            changes: {
                category: "residence",
                priority: "medium",
                team: "facilities",
                nextAction: "Inspect ceiling fan mount in Kaveri Hostel Room 204.",
                handoff: "Check fan bracket and capacitor in Kaveri Hostel Room 204.",
                status: "assigned",
                triageSource: "ai-accepted",
            },
        }),
    });
    assert.equal(assignRes.status, 200);

    const activeRes = await fetch(`${base}/api/requests/${createdReq.id}/review`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ actorId: staffAcc.id, changes: { status: "active" } }),
    });
    assert.equal(activeRes.status, 200);

    const updateRes = await fetch(`${base}/api/requests/${createdReq.id}/updates`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ actorId: staffAcc.id, text: "Technician is on the way to Room 204." }),
    });
    assert.equal(updateRes.status, 201);

    const resolvedRes = await fetch(`${base}/api/requests/${createdReq.id}/review`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ actorId: staffAcc.id, changes: { status: "resolved" } }),
    });
    assert.equal(resolvedRes.status, 200);

    // 5. Verify persisted state via GET /api/requests
    const listRes = await fetch(`${base}/api/requests`);
    assert.equal(listRes.status, 200);
    const { requests } = await listRes.json();
    const persisted = requests.find(r => r.id === createdReq.id);
    assert.ok(persisted);
    assert.equal(persisted.review.status, "resolved");
    assert.equal(persisted.review.team, "facilities");
    assert.ok(persisted.review.assignedAt);
    assert.ok(persisted.review.firstResponseAt);
    assert.ok(persisted.review.resolvedAt);
    assert.equal(persisted.review.updates.length, 1);
    assert.deepEqual(persisted.review.statusHistory.map(s => s.status), ["assigned", "active", "resolved"]);
});
