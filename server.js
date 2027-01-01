// server.js
const express = require("express");
const session = require("express-session");
const bcrypt = require("bcryptjs"); // pure-JS (SteamOS-friendly)
const multer = require("multer");
const path = require("path");
const fs = require("fs");
const crypto = require("crypto");
const SQLiteStore = require("connect-sqlite3")(session);
const db = require("./db");

const DATA_DIR = process.env.DATA_DIR || __dirname;
const UPLOAD_DIR = process.env.UPLOAD_DIR || path.join(DATA_DIR, "uploads");
fs.mkdirSync(DATA_DIR, { recursive: true });
fs.mkdirSync(UPLOAD_DIR, { recursive: true });

const app = express();
app.set("trust proxy", 1);
app.use(express.json());
app.use(express.urlencoded({ extended: true }));
if (!process.env.SESSION_SECRET) {
    console.warn("WARNING: SESSION_SECRET is not set. Set a strong SESSION_SECRET environment variable in production.");
}
app.use(session({
    secret: process.env.SESSION_SECRET || "change-this-secret",
    store: new SQLiteStore({ db: "sessions.sqlite", dir: DATA_DIR }),
    resave: false,
    saveUninitialized: false,
    cookie: { httpOnly: true, sameSite: "lax", secure: "auto" }
}));
app.use(express.static(path.join(__dirname, "public")));
app.use("/uploads", express.static(UPLOAD_DIR));

// Only allow common image types, max 5 MB
const upload = multer({
    dest: UPLOAD_DIR,
    limits: { fileSize: 5 * 1024 * 1024 },
    fileFilter: (req, file, cb) => {
        const ok = /image\/(png|jpeg|gif|webp)/.test(file.mimetype);
        cb(ok ? null : new Error("Images only"), ok);
    }
});

function requireAuth(req, res, next) {
    const effective = getEffectiveUser(req);
    if (!effective) return res.status(401).json({ error: "Login required" });
    next();
}

function requireRealAdmin(req, res, next) {
    if (!req.session.user || req.session.user.role !== "admin") {
        return res.status(403).json({ error: "Admin only" });
    }
    next();
}

function getEffectiveUser(req) {
    if (!req.session.user) return null;
    const viewAs = req.session.viewAs;
    if (req.session.user.role === 'admin' && viewAs === 'guest') {
        return null; // simulate logged out
    }
    if (req.session.user.role === 'admin' && viewAs === 'user') {
        return { ...req.session.user, role: 'user', viewAs: 'user', realRole: 'admin' };
    }
    return { ...req.session.user, realRole: req.session.user.role, viewAs: req.session.viewAs || 'self' };
}

function publicUserRow(user) {
    if (!user) return null;
    return {
        id: user.id,
        username: user.username,
        role: user.role,
        display_name: user.display_name || '',
        bio: user.bio || '',
        avatar_path: user.avatar_path || '',
        email: user.email || '',
        email_verified: !!user.email_verified
    };
}

function isValidEmail(email) {
    return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(String(email || "").trim());
}

function makeVerifyToken() {
    return crypto.randomBytes(24).toString("hex");
}

function buildVerifyLink(req, token) {
    const base = process.env.BASE_URL || `${req.protocol}://${req.get("host")}`;
    return `${base}/verify.html?token=${encodeURIComponent(token)}`;
}

function sendEmail(toEmail, subject, text, html) {
    // Optional SMTP: set SMTP_HOST, SMTP_PORT, SMTP_USER, SMTP_PASS, SMTP_FROM
    // If not configured, log to server console (dev-friendly).
    const host = process.env.SMTP_HOST;
    const from = process.env.SMTP_FROM || process.env.SMTP_USER || "no-reply@example.com";
    if (!host) {
        console.log(`[email] To: ${toEmail}`);
        console.log(`[email] Subject: ${subject}`);
        console.log(`[email] Text: ${text}`);
        return Promise.resolve({ delivered: false });
    }

    let nodemailer;
    try {
        nodemailer = require("nodemailer");
    } catch (e) {
        console.log("[email] SMTP_HOST set but 'nodemailer' is not installed. Email content:");
        console.log(`To: ${toEmail}\nSubject: ${subject}\n${text}`);
        return Promise.resolve({ delivered: false });
    }

    const port = Number(process.env.SMTP_PORT || 587);
    const secure = String(process.env.SMTP_SECURE || "").toLowerCase() === "true" || port === 465;
    const transporter = nodemailer.createTransport({
        host,
        port,
        secure,
        auth: process.env.SMTP_USER ? { user: process.env.SMTP_USER, pass: process.env.SMTP_PASS || "" } : undefined
    });

    return transporter.sendMail({ from, to: toEmail, subject, text, html })
        .then(() => ({ delivered: true }))
        .catch((err) => {
            console.error("Email send failed:", err.message);
            console.log(`[email fallback] To: ${toEmail}\nSubject: ${subject}\n${text}`);
            return { delivered: false, error: err.message };
        });
}

function sendVerificationEmail(toEmail, link) {
    return sendEmail(
        toEmail,
        "Verify your email",
        `Verify your email by opening this link: ${link}`,
        `<p>Verify your email by opening this link:</p><p><a href="${link}">${link}</a></p>`
    ).then((result) => ({ ...result, devLink: link }));
}

function notifyAdminsAboutPost(req, { postId, actorUserId, actorName, title, board, hasImage }) {
    const kind = hasImage ? "image" : "text";
    const message = `New ${kind} post in /${board}/ by ${actorName}: "${title}"`;
    const base = process.env.BASE_URL || `${req.protocol}://${req.get("host")}`;
    const postUrl = `${base}/post.html?id=${encodeURIComponent(postId)}`;

    db.all("SELECT id, email FROM users WHERE role = 'admin'", [], (err, admins) => {
        if (err || !admins) {
            if (err) console.error("notifyAdminsAboutPost lookup failed:", err.message);
            return;
        }
        const stmt = db.prepare("INSERT INTO notifications (user_id, type, message, post_id, actor_user_id) VALUES (?, 'new_post', ?, ?, ?)");
        for (const admin of admins) {
            stmt.run([admin.id, message, postId, actorUserId], (e) => {
                if (e) console.error("notification insert failed:", e.message);
            });
            const email = String(admin.email || "").trim().toLowerCase();
            if (email) {
                sendEmail(
                    email,
                    `[Imageboard] New ${kind} post in /${board}/`,
                    `${message}\n\nView post: ${postUrl}`,
                    `<p>${message.replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;')}</p><p><a href="${postUrl}">View post</a></p>`
                ).catch((e) => console.error("admin notify email failed:", e.message));
            }
        }
        stmt.finalize();
    });
}

function getSessionUserFromDb(req, cb) {
    if (!req.session.user) return cb(null, null);
    db.get("SELECT id, username, role, display_name, bio, avatar_path FROM users WHERE id = ?", [req.session.user.id], (err, row) => {
        if (err || !row) return cb(err, null);
        // keep session in sync with core fields
        req.session.user.username = row.username;
        req.session.user.role = row.role;
        cb(null, row);
    });
}

app.post("/api/register", async (req, res) => {
    const { username, password, email } = req.body || {};
    if (!username || !password) return res.status(400).json({ error: "Missing fields" });
    const cleanEmail = String(email || "").trim().toLowerCase();
    if (cleanEmail && !isValidEmail(cleanEmail)) return res.status(400).json({ error: "Invalid email" });

    const finishCreate = async () => {
        const hash = bcrypt.hashSync(password, 10);
        const verifyToken = cleanEmail ? makeVerifyToken() : "";
        const verifyExpires = cleanEmail ? (Date.now() + 1000 * 60 * 60 * 24) : 0; // 24h
        db.run(
            "INSERT INTO users (username, password_hash, email, email_verified, email_verify_token, email_verify_expires) VALUES (?, ?, ?, 0, ?, ?)",
            [username.trim(), hash, cleanEmail, verifyToken, verifyExpires],
            async function (err) {
                if (err) return res.status(400).json({ error: "Username taken" });
                req.session.user = { id: this.lastID, username: username.trim(), role: "user" };
                req.session.viewAs = null;
                let verification = null;
                if (cleanEmail) {
                    const link = buildVerifyLink(req, verifyToken);
                    verification = await sendVerificationEmail(cleanEmail, link);
                }
                res.json({ ok: true, verificationSent: !!cleanEmail, verification });
            }
        );
    };

    if (cleanEmail) {
        db.get("SELECT id FROM users WHERE LOWER(email) = ? AND email <> ''", [cleanEmail], async (err, row) => {
            if (err) return res.status(500).json({ error: "DB error" });
            if (row) return res.status(400).json({ error: "Email already in use" });
            finishCreate();
        });
    } else {
        finishCreate();
    }
});

app.post("/api/login", (req, res) => {
    const { username, password } = req.body;
    db.get("SELECT * FROM users WHERE username = ?", [(username || "").trim()], (err, user) => {
        if (err) return res.status(500).json({ error: "DB error" });
        if (!user || !bcrypt.compareSync(password || "", user.password_hash)) {
            return res.status(401).json({ error: "Invalid credentials" });
        }
        req.session.user = { id: user.id, username: user.username, role: user.role };
        req.session.viewAs = null;
        res.json({ ok: true });
    });
});

app.post("/api/logout", (req, res) => {
    req.session.destroy(() => res.json({ ok: true }));
});

app.post("/api/change-password", requireAuth, (req, res) => {
    const { currentPassword, newPassword } = req.body || {};
    if (!currentPassword || !newPassword) return res.status(400).json({ error: "Missing fields" });
    if (String(newPassword).length < 6) return res.status(400).json({ error: "New password must be at least 6 characters" });

    db.get("SELECT * FROM users WHERE id = ?", [req.session.user.id], (err, user) => {
        if (err || !user) return res.status(500).json({ error: "DB error" });
        if (!bcrypt.compareSync(String(currentPassword), user.password_hash)) {
            return res.status(401).json({ error: "Current password is incorrect" });
        }
        const hash = bcrypt.hashSync(String(newPassword), 10);
        db.run("UPDATE users SET password_hash = ? WHERE id = ?", [hash, req.session.user.id], function (err2) {
            if (err2) return res.status(500).json({ error: "DB error" });
            res.json({ ok: true });
        });
    });
});

app.get("/api/me", (req, res) => {
    const real = req.session.user || null;
    const viewAs = (real && real.role === "admin") ? (req.session.viewAs || "self") : "self";
    const effective = getEffectiveUser(req);
    if (!effective) {
        return res.json({ user: null, viewAs, realRole: real ? real.role : null });
    }
    db.get("SELECT id, username, role, display_name, bio, avatar_path, email, email_verified FROM users WHERE id = ?", [effective.id], (err, row) => {
        if (err || !row) {
            return res.json({ user: { ...effective }, viewAs, realRole: real ? real.role : null });
        }
        res.json({
            user: { ...publicUserRow(row), viewAs: effective.viewAs, realRole: effective.realRole },
            viewAs,
            realRole: real ? real.role : null
        });
    });
});

app.post("/api/admin/view-as", requireRealAdmin, (req, res) => {
    const mode = String((req.body || {}).mode || "self");
    if (!["self", "user", "guest"].includes(mode)) {
        return res.status(400).json({ error: "Invalid mode" });
    }
    req.session.viewAs = mode === "self" ? null : mode;
    const real = req.session.user || null;
    res.json({
        ok: true,
        user: getEffectiveUser(req),
        viewAs: (real && real.role === "admin") ? (req.session.viewAs || "self") : "self",
        realRole: real ? real.role : null
    });
});

// Profile
app.put("/api/profile", requireAuth, (req, res) => {
    const real = req.session.user;
    if (!real) return res.status(401).json({ error: "Login required" });
    const display_name = String((req.body || {}).display_name || "").trim().slice(0, 40);
    const bio = String((req.body || {}).bio || "").trim().slice(0, 300);
    db.run(
        "UPDATE users SET display_name = ?, bio = ? WHERE id = ?",
        [display_name, bio, real.id],
        function (err) {
            if (err) return res.status(500).json({ error: "DB error" });
            db.get("SELECT id, username, role, display_name, bio, avatar_path FROM users WHERE id = ?", [real.id], (err2, row) => {
                if (err2 || !row) return res.status(500).json({ error: "DB error" });
                res.json({ ok: true, profile: publicUserRow(row) });
            });
        }
    );
});

app.post("/api/profile/avatar", requireAuth, (req, res) => {
    const real = req.session.user;
    if (!real) return res.status(401).json({ error: "Login required" });
    upload.single("avatar")(req, res, (uploadErr) => {
        if (uploadErr) return res.status(400).json({ error: uploadErr.message || "Upload failed" });
        if (!req.file) return res.status(400).json({ error: "Missing file" });
        const ext = path.extname(req.file.originalname).toLowerCase() || ".jpg";
        const safeName = "avatar-" + real.id + "-" + Date.now() + ext;
        const finalPath = path.join(UPLOAD_DIR, safeName);
        fs.renameSync(req.file.path, finalPath);
        db.get("SELECT avatar_path FROM users WHERE id = ?", [real.id], (err, row) => {
            const old = row && row.avatar_path;
            db.run("UPDATE users SET avatar_path = ? WHERE id = ?", ["/uploads/" + safeName, real.id], function (err2) {
                if (err2) return res.status(500).json({ error: "DB error" });
                if (old && old.startsWith("/uploads/avatar-")) {
                    const oldPath = path.join(UPLOAD_DIR, path.basename(old));
                    fs.unlink(oldPath, () => {});
                }
                res.json({ ok: true, avatar_path: "/uploads/" + safeName });
            });
        });
    });
});

app.put("/api/account/email", requireAuth, async (req, res) => {
    const real = req.session.user;
    if (!real) return res.status(401).json({ error: "Login required" });
    const cleanEmail = String((req.body || {}).email || "").trim().toLowerCase();
    if (cleanEmail && !isValidEmail(cleanEmail)) return res.status(400).json({ error: "Invalid email" });

    db.get("SELECT email, email_verified FROM users WHERE id = ?", [real.id], (err, existing) => {
        if (err || !existing) return res.status(500).json({ error: "DB error" });
        const currentEmail = String(existing.email || "").trim().toLowerCase();
        if (cleanEmail === currentEmail) {
            return res.json({ ok: true, email: currentEmail, email_verified: !!existing.email_verified, unchanged: true });
        }

        const save = () => {
            const token = cleanEmail ? makeVerifyToken() : "";
            const expires = cleanEmail ? (Date.now() + 1000 * 60 * 60 * 24) : 0;
            db.run(
                "UPDATE users SET email = ?, email_verified = 0, email_verify_token = ?, email_verify_expires = ? WHERE id = ?",
                [cleanEmail, token, expires, real.id],
                function (err2) {
                    if (err2) return res.status(500).json({ error: "DB error" });
                    res.json({ ok: true, email: cleanEmail, email_verified: false, needsVerification: !!cleanEmail });
                }
            );
        };

        if (cleanEmail) {
            db.get("SELECT id FROM users WHERE LOWER(email) = ? AND email <> '' AND id <> ?", [cleanEmail, real.id], (err2, row) => {
                if (err2) return res.status(500).json({ error: "DB error" });
                if (row) return res.status(400).json({ error: "Email already in use" });
                save();
            });
        } else {
            save();
        }
    });
});

app.post("/api/account/email/send-verification", requireAuth, async (req, res) => {
    const real = req.session.user;
    if (!real) return res.status(401).json({ error: "Login required" });
    db.get("SELECT id, email, email_verified FROM users WHERE id = ?", [real.id], async (err, row) => {
        if (err || !row) return res.status(500).json({ error: "DB error" });
        const email = String(row.email || "").trim().toLowerCase();
        if (!email) return res.status(400).json({ error: "No email set" });
        if (row.email_verified) return res.json({ ok: true, alreadyVerified: true });

        const token = makeVerifyToken();
        const expires = Date.now() + 1000 * 60 * 60 * 24;
        db.run("UPDATE users SET email_verify_token = ?, email_verify_expires = ? WHERE id = ?", [token, expires, real.id], async (err2) => {
            if (err2) return res.status(500).json({ error: "DB error" });
            const link = buildVerifyLink(req, token);
            const verification = await sendVerificationEmail(email, link);
            res.json({ ok: true, verificationSent: true, verification });
        });
    });
});

app.post("/api/verify-email", async (req, res) => {
    const token = String((req.body || {}).token || "").trim();
    if (!token) return res.status(400).json({ error: "Missing token" });
    db.get("SELECT id, email_verify_expires, email_verified FROM users WHERE email_verify_token = ?", [token], (err, row) => {
        if (err) return res.status(500).json({ error: "DB error" });
        if (!row) return res.status(400).json({ error: "Invalid or expired token" });
        if (row.email_verified) return res.json({ ok: true, alreadyVerified: true });
        if (!row.email_verify_expires || Number(row.email_verify_expires) < Date.now()) {
            return res.status(400).json({ error: "Invalid or expired token" });
        }
        db.run("UPDATE users SET email_verified = 1, email_verify_token = '', email_verify_expires = 0 WHERE id = ?", [row.id], function (err2) {
            if (err2) return res.status(500).json({ error: "DB error" });
            res.json({ ok: true });
        });
    });
});

app.delete("/api/profile/avatar", requireAuth, (req, res) => {
    const real = req.session.user;
    if (!real) return res.status(401).json({ error: "Login required" });
    db.get("SELECT avatar_path FROM users WHERE id = ?", [real.id], (err, row) => {
        const old = row && row.avatar_path;
        db.run("UPDATE users SET avatar_path = '' WHERE id = ?", [real.id], function (err2) {
            if (err2) return res.status(500).json({ error: "DB error" });
            if (old && old.startsWith("/uploads/avatar-")) {
                const oldPath = path.join(UPLOAD_DIR, path.basename(old));
                fs.unlink(oldPath, () => {});
            }
            res.json({ ok: true });
        });
    });
});

// Notifications (admin)
app.get("/api/notifications", requireRealAdmin, (req, res) => {
    db.all(
        `SELECT n.*, users.username AS actor_username, users.display_name AS actor_display_name
         FROM notifications n
         LEFT JOIN users ON users.id = n.actor_user_id
         WHERE n.user_id = ?
         ORDER BY n.created_at DESC
         LIMIT 100`,
        [req.session.user.id],
        (err, rows) => {
            if (err) return res.status(500).json({ error: "DB error" });
            res.json(rows || []);
        }
    );
});

app.get("/api/notifications/unread-count", requireRealAdmin, (req, res) => {
    db.get("SELECT COUNT(*) AS count FROM notifications WHERE user_id = ? AND is_read = 0", [req.session.user.id], (err, row) => {
        if (err) return res.status(500).json({ error: "DB error" });
        res.json({ count: (row && row.count) || 0 });
    });
});

app.post("/api/notifications/mark-read", requireRealAdmin, (req, res) => {
    const ids = Array.isArray((req.body || {}).ids) ? (req.body || {}).ids.map(n => Number(n)).filter(Number.isFinite) : null;
    if (ids && ids.length > 0) {
        const placeholders = ids.map(() => "?").join(",");
        db.run(`UPDATE notifications SET is_read = 1 WHERE user_id = ? AND id IN (${placeholders})`, [req.session.user.id, ...ids], function (err) {
            if (err) return res.status(500).json({ error: "DB error" });
            res.json({ ok: true });
        });
    } else {
        db.run("UPDATE notifications SET is_read = 1 WHERE user_id = ?", [req.session.user.id], function (err) {
            if (err) return res.status(500).json({ error: "DB error" });
            res.json({ ok: true });
        });
    }
});

// Favorites
app.get("/api/favorites", requireAuth, (req, res) => {
    const sql = `
        SELECT posts.*, users.username, users.role AS user_role, users.display_name AS user_display_name, users.avatar_path AS user_avatar_path
        FROM favorites
        JOIN posts ON posts.id = favorites.post_id
        JOIN users ON users.id = posts.user_id
        WHERE favorites.user_id = ?
        ORDER BY favorites.created_at DESC`;
    db.all(sql, [req.session.user.id], (err, rows) => res.json(rows || []));
});

app.get("/api/favorites/ids", requireAuth, (req, res) => {
    db.all("SELECT post_id FROM favorites WHERE user_id = ?", [req.session.user.id], (err, rows) => {
        res.json((rows || []).map(r => r.post_id));
    });
});

app.post("/api/posts/:id/favorite", requireAuth, (req, res) => {
    db.run(
        "INSERT OR IGNORE INTO favorites (user_id, post_id) VALUES (?, ?)",
        [req.session.user.id, req.params.id],
        function (err) {
            if (err) return res.status(500).json({ error: "DB error" });
            res.json({ ok: true, favorited: true });
        }
    );
});

app.delete("/api/posts/:id/favorite", requireAuth, (req, res) => {
    db.run(
        "DELETE FROM favorites WHERE user_id = ? AND post_id = ?",
        [req.session.user.id, req.params.id],
        function (err) {
            if (err) return res.status(500).json({ error: "DB error" });
            res.json({ ok: true, favorited: false });
        }
    );
});

function normalizeTags(input) {
    return String(input || "")
        .split(",")
        .map(t => t.trim().toLowerCase())
        .filter(Boolean)
        .map(t => t.replace(/[^a-z0-9_-]/g, ""))
        .filter(Boolean)
        .filter((t, i, arr) => arr.indexOf(t) === i)
        .slice(0, 10)
        .join(",");
}

app.post("/api/posts", requireAuth, (req, res) => {
    const contentType = req.headers["content-type"] || "";

    // Admin image post (multipart)
    if (contentType.includes("multipart/form-data")) {
        if (req.session.user.role !== "admin") {
            return res.status(403).json({ error: "Only admins can upload images" });
        }
        return upload.single("image")(req, res, (uploadErr) => {
            if (uploadErr) return res.status(400).json({ error: uploadErr.message || "Upload failed" });
            const { title, body, board, tags } = req.body;
            if (!req.file || !title || !board) return res.status(400).json({ error: "Missing fields" });

            // Keep a safe extension
            const ext = path.extname(req.file.originalname).toLowerCase() || ".jpg";
            const safeName = req.file.filename + ext;
            fs.renameSync(req.file.path, path.join(UPLOAD_DIR, safeName));

            db.run(
                "INSERT INTO posts (user_id, board, title, body, image_path, tags) VALUES (?, ?, ?, ?, ?, ?)",
                [req.session.user.id, board, title.trim(), (body || "").trim(), "/uploads/" + safeName, normalizeTags(tags)],
                function (err) {
                    if (err) return res.status(500).json({ error: "DB error" });
                    const actorName = req.session.user.display_name || req.session.user.username || "Someone";
                    notifyAdminsAboutPost(req, { postId: this.lastID, actorUserId: req.session.user.id, actorName, title: title.trim(), board, hasImage: true });
                    res.json({ id: this.lastID });
                }
            );
        });
    }

    // Text-only post (any logged-in user)
    const { title, body, board, tags } = req.body;
    if (!title || !board || !body || !String(body).trim()) {
        return res.status(400).json({ error: "Title, board, and message are required for text posts" });
    }
    db.run(
        "INSERT INTO posts (user_id, board, title, body, image_path, tags) VALUES (?, ?, ?, ?, ?, ?)",
        [req.session.user.id, board, String(title).trim(), String(body).trim(), null, normalizeTags(tags)],
        function (err) {
            if (err) return res.status(500).json({ error: "DB error" });
            const actorName = req.session.user.display_name || req.session.user.username || "Someone";
            notifyAdminsAboutPost(req, { postId: this.lastID, actorUserId: req.session.user.id, actorName, title: String(title).trim(), board, hasImage: false });
            res.json({ id: this.lastID });
        }
    );
});

// List posts, optionally filtered by board (tab) and/or search query
app.get("/api/posts", (req, res) => {
    const { board, q } = req.query;
    const params = [];
    let sql = `
    SELECT posts.*, users.username, users.role AS user_role, users.display_name AS user_display_name, users.avatar_path AS user_avatar_path
    FROM posts JOIN users ON users.id = posts.user_id
    WHERE 1=1`;
    if (board) { sql += " AND posts.board = ?"; params.push(board); }
    if (q) {
        sql += " AND (posts.title LIKE ? OR posts.body LIKE ? OR users.username LIKE ?)";
        const like = `%${q}%`;
        params.push(like, like, like);
    }
    sql += " ORDER BY posts.created_at DESC";
    db.all(sql, params, (err, rows) => res.json(rows || []));
});

// Single post
app.get("/api/posts/:id", (req, res) => {
    db.get(
        `SELECT posts.*, users.username, users.role AS user_role, users.display_name AS user_display_name, users.bio AS user_bio, users.avatar_path AS user_avatar_path FROM posts
        JOIN users ON users.id = posts.user_id WHERE posts.id = ?`,
        [req.params.id],
        (err, row) => row ? res.json(row) : res.status(404).json({ error: "Not found" })
    );
});

app.put("/api/posts/:id", requireAuth, (req, res) => {
    const { title, body, board, tags } = req.body || {};
    if (!title || !board) return res.status(400).json({ error: "Missing fields" });

    db.get("SELECT * FROM posts WHERE id = ?", [req.params.id], (err, post) => {
        if (err) return res.status(500).json({ error: "DB error" });
        if (!post) return res.status(404).json({ error: "Not found" });

        const effective = getEffectiveUser(req);
        const isOwner = effective && post.user_id === effective.id;
        const isAdmin = effective && effective.role === "admin";
        if (!isOwner && !isAdmin) return res.status(403).json({ error: "Forbidden" });

        const nextBody = String(body || "").trim();
        if (!post.image_path && !nextBody) {
            return res.status(400).json({ error: "Text posts require a message" });
        }

        db.run(
            "UPDATE posts SET title = ?, body = ?, board = ?, tags = ? WHERE id = ?",
            [String(title).trim(), nextBody, String(board).trim(), normalizeTags(tags), req.params.id],
            function (err2) {
                if (err2) return res.status(500).json({ error: "DB error" });
                res.json({ ok: true });
            }
        );
    });
});

app.get("/api/posts/:id/comments", (req, res) => {
    db.all(
        `SELECT comments.*, users.username, users.display_name AS user_display_name, users.avatar_path AS user_avatar_path FROM comments
        JOIN users ON users.id = comments.user_id
        WHERE post_id = ? ORDER BY created_at ASC`,
        [req.params.id],
        (err, rows) => res.json(rows || [])
    );
});

app.post("/api/posts/:id/comments", requireAuth, (req, res) => {
    const { body } = req.body;
    if (!body || !body.trim()) return res.status(400).json({ error: "Empty comment" });
    db.run(
        "INSERT INTO comments (post_id, user_id, body) VALUES (?, ?, ?)",
           [req.params.id, req.session.user.id, body.trim()],
           function (err) {
               if (err) return res.status(500).json({ error: "DB error" });
               res.json({ id: this.lastID });
           }
    );
});

app.delete("/api/posts/:id", requireAuth, (req, res) => {
    db.get("SELECT * FROM posts WHERE id = ?", [req.params.id], (err, post) => {
        if (!post) return res.status(404).json({ error: "Not found" });
        const effective = getEffectiveUser(req);
        const isOwner = effective && post.user_id === effective.id;
        const isAdmin = effective && effective.role === "admin";
        if (!isOwner && !isAdmin) return res.status(403).json({ error: "Forbidden" });

        db.run("DELETE FROM favorites WHERE post_id = ?", [post.id]);
        db.run("DELETE FROM comments WHERE post_id = ?", [post.id]);
        db.run("DELETE FROM posts WHERE id = ?", [post.id], () => {
            // remove image file from disk (if any)
            if (post.image_path) {
                const filePath = path.join(UPLOAD_DIR, path.basename(post.image_path));
                fs.unlink(filePath, () => res.json({ ok: true })); // ignore unlink errors
            } else {
                res.json({ ok: true });
            }
        });
    });
});

// Optional admin bootstrap via env vars (useful on fresh cloud databases)
function bootstrapAdminFromEnv() {
    const username = String(process.env.ADMIN_USERNAME || "").trim();
    if (!username) return;
    const password = String(process.env.ADMIN_PASSWORD || "");
    db.get("SELECT id, role FROM users WHERE username = ?", [username], (err, row) => {
        if (err) { console.error("[admin-bootstrap] DB error:", err.message); return; }
        if (row) {
            if (row.role !== "admin") {
                db.run("UPDATE users SET role = ? WHERE id = ?", ["admin", row.id], (e) => {
                    if (e) console.error("[admin-bootstrap] Promote failed:", e.message);
                    else console.log(`[admin-bootstrap] Promoted "${username}" to admin.`);
                });
            }
            return;
        }
        if (password.length < 6) {
            console.log(`[admin-bootstrap] User "${username}" not found. Register it on the site first (or set ADMIN_PASSWORD >= 6 chars to auto-create), then restart.`);
            return;
        }
        const hash = bcrypt.hashSync(password, 10);
        db.run("INSERT INTO users (username, password_hash, role) VALUES (?, ?, 'admin')", [username, hash], (e) => {
            if (e) console.error("[admin-bootstrap] Create admin failed:", e.message);
            else console.log(`[admin-bootstrap] Created admin account "${username}".`);
        });
    });
}
setTimeout(bootstrapAdminFromEnv, 1500);

const PORT = process.env.PORT || 3000;
app.listen(PORT, "0.0.0.0", () => console.log(`Running on port ${PORT} (DATA_DIR=${DATA_DIR})`));
