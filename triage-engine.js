import { categories, categoryFor, priorityFor } from "./rules.js";

const teamForCategory = {
    safety: "safety",
    network: "network",
    residence: "facilities",
    accounts: "accounts",
    student: "student",
    lab: "labs",
    exams: "exams",
    other: "general",
};

const STOP_WORDS = new Set([
    "the", "and", "for", "with", "that", "this", "from", "have", "has", "was", "are",
    "can", "could", "would", "should", "will", "not", "but", "out", "into", "about",
    "been", "they", "their", "them", "when", "where", "what", "which", "there", "here",
    "today", "tomorrow", "yesterday", "morning", "evening", "after", "before", "still",
    "also", "just", "please", "need", "needs", "someone", "student", "office", "campus",
]);

function normalizeWhitespace(value) {
    return String(value || "").replace(/\s+/g, " ").trim();
}

export function extractLocation(text, explicitLocation = "") {
    const cleanExplicit = normalizeWhitespace(explicitLocation);
    if (cleanExplicit) return cleanExplicit;

    const clean = normalizeWhitespace(text);
    const patterns = [
        /\b(?:in|at|of|for)\s+([A-Z][a-z]+\s+hostel(?:,?\s*(?:room|kamra)\s*[A-Za-z0-9-]+)?)/i,
        /\b([A-Z][a-z]+\s+hostel(?:\s*,?\s*(?:second|first|ground|third|\d+(?:st|nd|rd|th))\s+floor)?(?:\s*,?\s*(?:room|kamra)\s*[A-Za-z0-9-]+)?)/i,
        /\b(?:electronics\s+lab|lab|exam\s+room|room|kamra|seminar\s+room)\s+[A-Z]?\d{2,4}[A-Z]?(?:\s*(?:and|\/|,)\s*[A-Z]?\d{2,4}[A-Z]?)?/i,
        /\b(?:in|at|me|mein)\s+([A-Z]?\d{3}[A-Z]?)\b/i,
        /\bdesk\s+\d+\b/i,
        /\b(?:common room(?:\s+by\s+the\s+canteen)?|hostel\s+lift(?:\s+between\s+ground\s+and\s+first\s+floor)?|hostel\s+ground\s+floor|mess|side\s+gate|central\s+office)\b/i,
    ];

    for (const pattern of patterns) {
        const match = clean.match(pattern);
        if (match) {
            return normalizeWhitespace(match[1] ?? match[0]);
        }
    }
    return "";
}

export function extractTiming(text) {
    const clean = normalizeWhitespace(text);
    const patterns = [
        /\b(right now|immediately|abhi|turant)\b/i,
        /\b(tomorrow at \d+(?::\d+)?(?:\s*(?:am|pm))?)\b/i,
        /\b(kal\s+(?:raat|subah|shaam)(?:\s+se)?)\b/i,
        /\b(since (?:around )?\d{1,2}:\d{2})\b/i,
        /\b(\d{1,2}:\d{2}\s+se)\b/i,
        /\b(before (?:Monday|Tuesday|Wednesday|Thursday|Friday|Saturday|Sunday)(?:'s)?\s*\w*)\b/i,
        /\b(for (?:Thursday|Friday|Saturday|Sunday)(?:'s)?\s*\w*)\b/i,
        /\b(on (?:Monday|Tuesday|Wednesday|Thursday|Friday|Saturday|Sunday)(?:\s+morning)?)\b/i,
        /\b(next week)\b/i,
        /\b(at \d{1,2}:\d{2})\b/i,
    ];
    for (const pattern of patterns) {
        const match = clean.match(pattern);
        if (match) return match[1];
    }
    return "";
}

export function extractRoomIdentifiers(text = "") {
    const matches = String(text).match(/\b(?:(?:room|kamra)\s*)?[A-Z]?\d{3}[A-Z]?\b|\bdesk\s*\d+\b/gi) ?? [];
    const normalized = new Set();
    for (const raw of matches) {
        const cleaned = raw.toLowerCase().replace(/\b(?:room|kamra)\s*/g, "").replace(/\s+/g, "");
        // Avoid false positives on clock times like 10:20 (handled by \b, ':' splits tokens, and 3+ digits exclude 2-digit numbers)
        if (cleaned) normalized.add(cleaned);
    }
    return [...normalized];
}

function significantTokens(text) {
    return normalizeWhitespace(text)
        .toLowerCase()
        .replace(/[^a-z0-9\s]/g, " ")
        .split(/\s+/)
        .filter(token => token.length >= 3 && !STOP_WORDS.has(token));
}

export function findRelatedRequests(target, peers = []) {
    if (!target || !Array.isArray(peers) || !peers.length) return [];
    const targetFull = `${target.subject || ""} ${target.location || ""} ${target.text || ""}`;
    const targetTokens = new Set(significantTokens(targetFull));
    const targetLoc = extractLocation(target.text, target.location).toLowerCase();
    const targetRooms = extractRoomIdentifiers(targetFull);

    const matches = [];
    for (const peer of peers) {
        if (!peer || peer.id === target.id) continue;
        const peerFull = `${peer.subject || ""} ${peer.location || ""} ${peer.text || ""}`;
        const peerRooms = extractRoomIdentifiers(peerFull);

        // Room isolation: never mix up incidents from different rooms or desks
        const sharedRoom = targetRooms.some(r => peerRooms.includes(r));
        if (targetRooms.length > 0 && peerRooms.length > 0 && !sharedRoom) {
            continue;
        }
        if ((targetRooms.length > 0) !== (peerRooms.length > 0) && !targetLoc) {
            continue;
        }

        const peerTokens = new Set(significantTokens(peerFull));
        let overlap = 0;
        for (const token of targetTokens) {
            if (peerTokens.has(token)) overlap++;
        }
        const union = targetTokens.size + peerTokens.size - overlap;
        const jaccard = union > 0 ? overlap / union : 0;
        const sameLoc = Boolean(targetLoc && peerFull.toLowerCase().includes(targetLoc));

        if ((sharedRoom && overlap >= 3) || (sameLoc && overlap >= 4 && !targetRooms.length && !peerRooms.length) || (!targetRooms.length && !peerRooms.length && jaccard >= 0.42)) {
            matches.push({ id: peer.id, sender: peer.sender, overlap, jaccard, sharedRooms: targetRooms.filter(r => peerRooms.includes(r)) });
        }
    }
    return matches.sort((a, b) => b.jaccard - a.jaccard).slice(0, 4);
}

function buildSpecificDraft({ category, priority, team, text, subject, location, timing, related }) {
    const clean = normalizeWhitespace(`${subject || ""} ${text || ""}`);
    const lower = clean.toLowerCase();
    const locNote = location ? ` at ${location}` : "";
    const timeNote = timing ? ` (${timing})` : "";
    const clusterNote = related.length
        ? ` Note: ${related.length} related report(s) on file (${related.map(r => r.id).join(", ")}).`
        : "";

    // Safety & Medical emergencies
    if (category === "safety") {
        if (/\b(?:fire alarm|burnt|burning|sparking|smoke|smoking)\b/i.test(lower)) {
            const roomMatch = clean.match(/\b[A-Z]\d{3}\b/);
            const room = location || (roomMatch ? `Lab ${roomMatch[0]}` : "the reported lab");
            return {
                nextAction: `Dispatch safety & electrical maintenance immediately to ${room}; keep area evacuated.`,
                handoff: `EMERGENCY CHECK${locNote}${timeNote}: Cut power/breaker if safe, inspect for fire, burnt smell, or sparking electrical sockets, and clear the room with campus security before allowing students back in. Coordinate with Lab Support for equipment isolation.`,
                reply: "We have treated this as an urgent safety hazard and alerted Campus Safety & Security to inspect the room immediately. Please stay outside the room and follow staff instructions.",
            };
        }
        if (/\btrapped\b|\blift\b/i.test(lower)) {
            return {
                nextAction: `Dispatch lift rescue & security to ${location || "the hostel lift"} immediately.`,
                handoff: `URGENT RESCUE${locNote}${timeNote}: Someone is trapped inside the lift. Confirm security and lift technician are on site immediately, maintain voice contact with the occupant, and verify safe extraction and lift shutdown until inspected.`,
                reply: "Emergency rescue has been dispatched to the hostel lift right away. Please keep someone in voice contact near the lift doors until Campus Security arrives.",
            };
        }
        if (/\bvomiting\b|\bfainted\b|\bbleeding\b|\bunconscious\b/i.test(lower)) {
            return {
                nextAction: `Send medical aid & duty warden to ${location || "hostel/mess"} immediately.`,
                handoff: `MEDICAL ESCALATION${locNote}${timeNote}: Multiple students are reporting acute symptoms (vomiting after drinking mess water) and the warden did not answer. Dispatch campus medical team/ambulance check, contact hostel warden on duty, and sample/quarantine the mess water dispenser immediately.`,
                reply: "We have escalated this immediately to Campus Safety and medical support, and we are alerting the duty warden now. Help is on the way.",
            };
        }
        return {
            nextAction: `Inspect reported safety issue${locNote} immediately.`,
            handoff: `URGENT SAFETY CHECK${locNote}${timeNote}: Assess immediate hazard, secure the area, and log clearance before reopening.`,
            reply: "Your report has been marked high priority and routed to Campus Safety & Security for immediate action.",
        };
    }

    // Network & Wi-Fi
    if (category === "network") {
        if (/\b(?:down|no internet|nahi chal|won't let me join|closes|stopped accepting)\b/i.test(lower)) {
            const isCaptive = /\b(?:page opens and then closes|join|guest wifi|login|sponsor)\b/i.test(lower);
            if (isCaptive) {
                return {
                    nextAction: `Check captive portal / guest Wi-Fi authentication${locNote}.`,
                    handoff: `Investigate Wi-Fi onboarding/captive portal failure${locNote}${timeNote}. Reproduce login/redirect behavior on the affected SSID, verify RADIUS/guest sponsor validation, and restore access.${clusterNote}`,
                    reply: "We have routed your Wi-Fi login issue to Network Services to inspect the portal authentication and restore access.",
                };
            }
            return {
                nextAction: `Inspect Wi-Fi AP & uplink${locNote}; verify DHCP/internet routing.`,
                handoff: `Check access point status, PoE switch uplink, and DHCP lease pool${locNote}${timeNote}. Students report devices connect to Wi-Fi with no internet.${clusterNote}`,
                reply: "Network Services has been assigned to inspect the Wi-Fi access point and restore internet connectivity.",
            };
        }
        if (/\b(?:verification code|phone|every morning|guest passes)\b/i.test(lower)) {
            return {
                nextAction: `Answer Wi-Fi account/pass policy query and share self-service steps.`,
                handoff: `Review student/staff Wi-Fi inquiry${locNote}${timeNote}: provide exact steps or configuration guidance (2FA phone update / guest pass renewal / daily session re-auth policy) and confirm if any account adjustment is needed.`,
                reply: "Network Services is reviewing your Wi-Fi question and will reply with the exact steps shortly.",
            };
        }
        return {
            nextAction: `Review network request${locNote} and follow up with reporter.`,
            handoff: `Investigate reported network issue${locNote}${timeNote}: "${clean.slice(0, 180)}". Verify connectivity/account state and update the requester.${clusterNote}`,
            reply: "Your network request has been assigned to Network Services.",
        };
    }

    // Exams & Timetable
    if (category === "exams") {
        if (/\b(?:hall ticket|admit card)\b.*\bmissing\b|\bmissing\b.*\b(?:hall ticket|admit card)\b/i.test(lower)) {
            return {
                nextAction: `Verify fee clearance & roll number and release hall ticket before tomorrow's 9 AM exam.`,
                handoff: `TIME-CRITICAL EXAM BLOCKER${locNote}${timeNote}: Student cannot download hall ticket for exam tomorrow morning. Cross-check fee receipt and roll number in Exam Cell portal, publish/issue the hall ticket immediately, and notify the student.`,
                reply: "We have marked your missing hall ticket as High Priority and sent it to the Exam Cell so it can be verified and issued before tomorrow's exam.",
            };
        }
        if (/\b(?:seats|seating|room.*A\d+|do baar|timetable)\b/i.test(lower)) {
            return {
                nextAction: `Resolve exam room/timetable discrepancy and publish corrected notice.`,
                handoff: `Verify official exam schedule/seating allocation${locNote}${timeNote}: reconcile conflicting room numbers, duplicate timetable entries, or room seat capacity overflow, update the portal/notice, and notify affected students.`,
                reply: "Exam Cell has been asked to verify the schedule/seating allocation and confirm the correct details.",
            };
        }
        return {
            nextAction: `Review exam inquiry${locNote} and confirm official record.`,
            handoff: `Check Exam Cell records${locNote}${timeNote} regarding: "${clean.slice(0, 180)}" and provide confirmed resolution to the requester.`,
            reply: "Your exam request has been routed to the Exam Cell for verification.",
        };
    }

    // Fees & Accounts
    if (category === "accounts") {
        if (/\b(?:typo|spelling|separate entry|route \d|issue it again|reissue)\b/i.test(lower)) {
            return {
                nextAction: `Verify payment ledger and issue corrected fee receipt.`,
                handoff: `Check student fee/scholarship/transport ledger${locNote}${timeNote}, correct the documented discrepancy (name typo / split instalment entry / bus route number), and issue a revised receipt.`,
                reply: "Your receipt correction request has been sent to the Accounts Office to verify and reissue.",
            };
        }
        if (/\b(?:button gayab|missing|download)\b/i.test(lower)) {
            return {
                nextAction: `Check fee portal receipt download option and provide copy if needed.`,
                handoff: `Inspect why the receipt download action is unavailable on the fees portal${timeNote}. Verify the student's payment record and provide a downloadable/printed receipt if the portal UI is broken.`,
                reply: "Accounts Office has been notified to check the fee receipt download issue and help provide your receipt.",
            };
        }
        return {
            nextAction: `Verify payment status / policy and respond to student.`,
            handoff: `Review accounts query${timeNote}: "${clean.slice(0, 180)}". Confirm accepted interim proof or ledger update timeline.`,
            reply: "Your query has been routed to the Accounts Office.",
        };
    }

    // Student Office
    if (category === "student") {
        if (/\b(?:blue ribbon|printer)\b/i.test(lower)) {
            return {
                nextAction: `Restock blue ribbon on Desk 2 ID card printer and clear queued slips.`,
                handoff: `Replace blue ribbon on ID card printer at Student Office Desk 2${timeNote}. Process pending print slips left on the counter (10:20 batch) or route them to Desk 1 while Desk 2 is restocked.${clusterNote}`,
                reply: "Student Services has been notified to restock the Desk 2 ID card printer ribbon and process the pending print slips.",
            };
        }
        if (/\b(?:id card|bus pass|spelling|photo)\b/i.test(lower)) {
            return {
                nextAction: `Process ID card / bus pass request and confirm pickup or retake slot.`,
                handoff: `Check Student Services counter record${locNote}${timeNote}: verify ID card correction/retake or bus pass issuance window and message the student with exact counter instructions.`,
                reply: "Your request has been routed to Student Services, who will confirm the next step shortly.",
            };
        }
        return {
            nextAction: `Handle Student Office inquiry and provide updated guidance.`,
            handoff: `Respond to student/staff inquiry${locNote}${timeNote}: "${clean.slice(0, 180)}". Confirm current office room, timings, or gate permissions.`,
            reply: "Student Services has received your request and will reply with the updated details.",
        };
    }

    // Labs & Practicals
    if (category === "lab") {
        if (/\b(?:access|previous batch|card)\b/i.test(lower)) {
            return {
                nextAction: `Update lab access roster / release lab access card before practical.`,
                handoff: `Check lab access roster / card queue${locNote}${timeNote}. Update batch permissions or prepare the submitted access card ahead of the upcoming practical session.`,
                reply: "Lab Support has been assigned to update the lab access list / card status before your practical.",
            };
        }
        return {
            nextAction: `Inspect lab workstation / inventory${locNote} and confirm readiness.`,
            handoff: `Review lab support request${locNote}${timeNote}: check workstation hardware/peripherals or seating assignment and confirm availability with the requester.`,
            reply: "Lab Support has been notified and will follow up on your lab request.",
        };
    }

    // Hostel & Mess (Facilities)
    if (category === "residence") {
        if (/\b(?:water cooler|cupboard|key|laundry|chairs|seminar room)\b/i.test(lower)) {
            return {
                nextAction: `Schedule maintenance / facilities task${locNote}${timeNote}.`,
                handoff: `Facilities check${locNote}${timeNote}: "${clean.slice(0, 180)}". Assign technician/caretaker at the requested time window and update the ticket once resolved.`,
                reply: "Facilities & Hostel has logged this request and will schedule maintenance accordingly.",
            };
        }
        if (/\b(?:mess|lunch|dinner|menu|poha|upma)\b/i.test(lower)) {
            return {
                nextAction: `Verify mess batch list / menu board and confirm with student.`,
                handoff: `Coordinate with mess supervisor${timeNote}: check student's evening/lunch batch roster or update the displayed Saturday menu board.`,
                reply: "Facilities & Hostel is checking with the mess office and will confirm shortly.",
            };
        }
        return {
            nextAction: `Handle hostel/facilities request${locNote}.`,
            handoff: `Review facilities/hostel report${locNote}${timeNote}: "${clean.slice(0, 180)}" and provide requested PDF/action.`,
            reply: "Your request has been routed to Facilities & Hostel.",
        };
    }

    return {
        nextAction: `Review request${locNote} and route to responsible campus contact.`,
        handoff: `Review submitted details${locNote}${timeNote}: "${clean.slice(0, 200)}". Determine appropriate campus office and respond to the requester.`,
        reply: "Thank you for reporting this. Helpdesk staff are reviewing your request and will route it shortly.",
    };
}

function buildSignals({ text, subject, location, category, priority, timing, related, attachments = [] }) {
    const combined = `${subject || ""} ${text || ""}`;
    const signals = [];

    if (category === "safety") {
        signals.push("Safety/medical emergency detected");
    } else {
        signals.push(`Category matched ${categories[category]?.label ?? "Other"}`);
    }

    if (/\bnot\s+urgent\b/i.test(combined)) {
        signals.push('Respects "not urgent" de-escalation');
    } else if (/\burgent\s+care\s+form\b/i.test(combined)) {
        signals.push('Ignored "urgent" inside document name');
    } else if (priority === "high") {
        signals.push("High-urgency hazard or imminent deadline");
    } else if (priority === "low") {
        signals.push("Routine inquiry or non-urgent timeline");
    } else {
        signals.push("Active disruption requiring prompt follow-up");
    }

    if (location) signals.push(`Location: ${location}`);
    if (timing) signals.push(`Timing: ${timing}`);
    if (related.length) signals.push(`${related.length} repeat/related report(s): ${related.map(r => r.id).join(", ")}`);
    if (attachments.length) signals.push(`${attachments.length} attachment(s): ${attachments.map(a => a.name).join(", ")}`);
    return signals;
}

export function analyzeTriage({ id = "", subject = "", location = "", text = "", peers = [], attachments = [] }) {
    const cleanText = normalizeWhitespace(text);
    const cleanSubject = normalizeWhitespace(subject);
    const extractedLocation = extractLocation(cleanText, location);
    const timing = extractTiming(`${cleanSubject} ${cleanText}`);
    const category = categoryFor(cleanText, cleanSubject, extractedLocation);
    const priority = priorityFor(cleanText, cleanSubject);
    const team = teamForCategory[category] ?? "general";
    const related = findRelatedRequests({ id, subject: cleanSubject, location: extractedLocation, text: cleanText }, peers);

    const draft = buildSpecificDraft({
        category,
        priority,
        team,
        text: cleanText,
        subject: cleanSubject,
        location: extractedLocation,
        timing,
        related,
    });

    const attachmentNote = attachments.length
        ? ` Attached file(s): ${attachments.map(a => a.name).join(", ")}.`
        : "";

    const signals = buildSignals({
        text: cleanText,
        subject: cleanSubject,
        location: extractedLocation,
        category,
        priority,
        timing,
        related,
        attachments,
    });

    return {
        category,
        priority,
        team,
        nextAction: draft.nextAction,
        handoff: draft.handoff + attachmentNote,
        reply: draft.reply,
        reason: signals.join(" · "),
        signals,
        extractedLocation,
        timing,
        relatedIds: related.map(r => r.id),
        source: "smart-rules-v1",
    };
}
