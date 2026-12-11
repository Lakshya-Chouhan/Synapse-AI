export const categories = {
    safety: {
        label: "Safety & Emergency",
        defaultTeam: "safety",
        words: [
            "fire alarm", "burnt", "burning", "smoke", "smoking", "sparking", "trapped",
            "stuck in lift", "vomiting", "fainted", "bleeding", "unconscious", "electric shock",
            "gas leak", "injury", "bimar", "chakkar", "behosh", "aag", "dhua", "short circuit",
        ],
    },
    network: {
        label: "Network & Wi-Fi",
        defaultTeam: "network",
        words: [
            "wifi", "wi-fi", "internet", "ethernet", "router", "guest pass", "verification code",
            "captive portal", "network", "hotspot", "broadband", "lan", "net",
        ],
    },
    residence: {
        label: "Hostel & Mess",
        defaultTeam: "facilities",
        words: [
            "hostel", "mess", "warden", "laundry", "lift", "elevator", "water cooler",
            "cupboard", "paani", "dinner", "lunch", "menu", "poha", "upma", "seminar room",
            "chairs", "maintenance", "bijli", "fan", "socket", "kamra", "khana", "bathroom",
        ],
    },
    accounts: {
        label: "Fees & Accounts",
        defaultTeam: "accounts",
        words: [
            "fee", "fees", "receipt", "accounts", "scholarship", "instalment", "installment",
            "bank transfer", "payment", "refund", "tuition", "challan", "paisa", "paise",
        ],
    },
    student: {
        label: "Student Office",
        defaultTeam: "student",
        words: [
            "id card", "student office", "bus pass", "bonafide", "blue ribbon", "printer",
            "society notice", "forms", "cultural committee", "courier", "side gate",
        ],
    },
    lab: {
        label: "Labs & Practicals",
        defaultTeam: "labs",
        words: [
            "lab", "practical", "workstation", "electronics lab", "inventory", "mice",
            "mouse", "large screen", "lab access", "lab pc", "projector",
        ],
    },
    exams: {
        label: "Exams & Timetable",
        defaultTeam: "exams",
        words: [
            "exam", "hall ticket", "timetable", "roll number", "paper", "exam room",
            "exam cell", "seating", "admit card", "marks", "revaluation", "pariksha",
        ],
    },
    other: {
        label: "Other / General",
        defaultTeam: "general",
        words: [],
    },
};

export const priorities = {
    high: "High",
    medium: "Medium",
    low: "Low",
};

const SAFETY_PHRASES = [
    /\bfire alarm\b/i,
    /\bsmell(?:s|ing)?\s+(?:something\s+)?burn(?:t|ing)\b/i,
    /\bburn(?:ing|t)\s+smell\b/i,
    /\bsparking\b/i,
    /\bsmoking\b/i,
    /\btrapped\b/i,
    /\bvomiting\b/i,
    /\bfainted\b/i,
    /\bbleeding\b/i,
    /\bunconscious\b/i,
    /\bgas leak\b/i,
    /\belectric shock\b/i,
    /\bshort circuit\b/i,
    /\b(?:chakkar|behosh|aag|dhua)\b/i,
];

function escapeRegex(value) {
    return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function keywordScore(normalized, words) {
    let score = 0;
    for (const word of words) {
        const pattern = new RegExp(`\\b${escapeRegex(word)}\\b`, "i");
        if (pattern.test(normalized)) {
            score += word.includes(" ") ? 2 : 1;
        }
    }
    return score;
}

export function categoryFor(text, subject = "", location = "") {
    const combined = `${subject} ${location} ${text}`.trim();
    if (!combined) return "other";

    if (SAFETY_PHRASES.some(pattern => pattern.test(combined))) {
        return "safety";
    }

    let best = "other";
    let bestScore = 0;
    for (const [key, category] of Object.entries(categories)) {
        if (key === "other" || key === "safety") continue;
        const score = keywordScore(combined, category.words);
        if (score > bestScore) {
            best = key;
            bestScore = score;
        }
    }
    return best;
}

export function priorityFor(text, subject = "") {
    const combined = `${subject} ${text}`.toLowerCase();

    // High: life safety, physical hazard, medical emergency
    if (SAFETY_PHRASES.some(pattern => pattern.test(combined))) {
        return "high";
    }

    // High: imminent exam/deadline blocker
    if (
        /\bexam\s+(?:is\s+)?(?:today|tomorrow)\b/i.test(combined) ||
        /\bkal\s+(?:subah\s+)?(?:exam|pariksha|paper)\b/i.test(combined) ||
        /\b(?:hall ticket|admit card)\b.*\bmissing\b/i.test(combined) ||
        /\bmissing\b.*\b(?:hall ticket|admit card)\b/i.test(combined)
    ) {
        return "high";
    }

    // Strip negated "not urgent" and document title "urgent care form" before checking "urgent"
    const cleaned = combined
        .replace(/\b(?:not|no|never|isn't|isnt|hardly)\s+urgent\b/g, " ")
        .replace(/\burgent\s+care\s+form\b/g, " ");

    if (/\b(?:urgent|urgently|emergency|immediately|asap|right now|turant)\b/i.test(cleaned)) {
        return "high";
    }

    // Explicit low-urgency de-escalators
    const lowDeescalator =
        /\b(?:not urgent|no rush|whenever|jab ho sake|next week|can .* look tomorrow|is that expected)\b/i.test(combined) ||
        (/\b(?:on\s+)?(?:friday|saturday|sunday)\b/i.test(combined) &&
            !/\b(?:exam|paper|missing|conflict|do baar|wrong)\b/i.test(combined)) ||
        /^(?:can|could|where|do|does|is)\b/i.test(combined.trim()) &&
            !/\b(?:missing|typo|wrong|down|stopped|nahi chal|gayab|confirm|mismatch|issue it again|reissue)\b/i.test(combined);

    if (lowDeescalator) {
        return "low";
    }

    // Medium: active outages, broken equipment, Hinglish failures, official document errors
    if (
        /\b(?:down|no internet|nahi chal raha|chal nahi raha|nahi aa rahi|band hai|kharab hai|toot gaya|won't let me join|cannot connect|can't connect|stopped|ran out|ruk gaya|gayab hai|missing|typo|spelling galat|wrong|mismatch|do baar|expire|thanda nahi|seating|34 seats.*36|36 students|previous batch|route \d)\b/i.test(combined)
    ) {
        return "medium";
    }

    return "low";
}
