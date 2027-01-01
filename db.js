// db.js
const path = require("path");
const fs = require("fs");
const sqlite3 = require("sqlite3").verbose();
const dataDir = process.env.DATA_DIR || __dirname;
fs.mkdirSync(dataDir, { recursive: true });
const db = new sqlite3.Database(path.join(dataDir, "imageboard.db"));

db.serialize(() => {
    db.run(`CREATE TABLE IF NOT EXISTS users (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        username TEXT UNIQUE NOT NULL,
        password_hash TEXT NOT NULL,
        role TEXT NOT NULL DEFAULT 'user',
        display_name TEXT DEFAULT '',
        bio TEXT DEFAULT '',
        avatar_path TEXT DEFAULT '',
        email TEXT DEFAULT '',
        email_verified INTEGER DEFAULT 0,
        email_verify_token TEXT DEFAULT '',
        email_verify_expires INTEGER DEFAULT 0,
        created_at DATETIME DEFAULT CURRENT_TIMESTAMP
    )`);

    // Migrate existing DBs: add profile columns if missing.
    db.all("PRAGMA table_info(users)", (err, cols) => {
        if (err || !cols) return;
        const names = cols.map(c => c.name);
        if (!names.includes('display_name')) db.run("ALTER TABLE users ADD COLUMN display_name TEXT DEFAULT ''");
        if (!names.includes('bio')) db.run("ALTER TABLE users ADD COLUMN bio TEXT DEFAULT ''");
        if (!names.includes('avatar_path')) db.run("ALTER TABLE users ADD COLUMN avatar_path TEXT DEFAULT ''");
        if (!names.includes('email')) db.run("ALTER TABLE users ADD COLUMN email TEXT DEFAULT ''");
        if (!names.includes('email_verified')) db.run("ALTER TABLE users ADD COLUMN email_verified INTEGER DEFAULT 0");
        if (!names.includes('email_verify_token')) db.run("ALTER TABLE users ADD COLUMN email_verify_token TEXT DEFAULT ''");
        if (!names.includes('email_verify_expires')) db.run("ALTER TABLE users ADD COLUMN email_verify_expires INTEGER DEFAULT 0");
    });

    db.run(`CREATE TABLE IF NOT EXISTS posts (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        user_id INTEGER NOT NULL,
        board TEXT NOT NULL,
        title TEXT NOT NULL,
        body TEXT,
        image_path TEXT,
        tags TEXT DEFAULT '',
        created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
        FOREIGN KEY(user_id) REFERENCES users(id)
    )`);

    // Migration for existing DBs where image_path was NOT NULL: rebuild table if needed.
    db.all("PRAGMA table_info(posts)", (err, cols) => {
        if (err || !cols) return;
        const img = cols.find(c => c.name === 'image_path');
        const hasTags = cols.some(c => c.name === 'tags');
        if (img && img.notnull === 1) {
            db.serialize(() => {
                db.run("BEGIN TRANSACTION");
                db.run(`CREATE TABLE IF NOT EXISTS posts_new (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    user_id INTEGER NOT NULL,
                    board TEXT NOT NULL,
                    title TEXT NOT NULL,
                    body TEXT,
                    image_path TEXT,
                    tags TEXT DEFAULT '',
                    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
                    FOREIGN KEY(user_id) REFERENCES users(id)
                )`);
                db.run("INSERT INTO posts_new (id,user_id,board,title,body,image_path,tags,created_at) SELECT id,user_id,board,title,body,image_path,'',created_at FROM posts");
                db.run("DROP TABLE posts");
                db.run("ALTER TABLE posts_new RENAME TO posts");
                db.run("COMMIT");
            });
        } else if (!hasTags) {
            db.run("ALTER TABLE posts ADD COLUMN tags TEXT DEFAULT ''");
        }
    });

    db.run(`CREATE TABLE IF NOT EXISTS comments (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        post_id INTEGER NOT NULL,
        user_id INTEGER NOT NULL,
        body TEXT NOT NULL,
        created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
        FOREIGN KEY(post_id) REFERENCES posts(id),
                                                 FOREIGN KEY(user_id) REFERENCES users(id)
    )`);

    db.run(`CREATE TABLE IF NOT EXISTS favorites (
        user_id INTEGER NOT NULL,
        post_id INTEGER NOT NULL,
        created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
        PRIMARY KEY (user_id, post_id),
        FOREIGN KEY(user_id) REFERENCES users(id),
        FOREIGN KEY(post_id) REFERENCES posts(id)
    )`);

    db.run(`CREATE TABLE IF NOT EXISTS notifications (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        user_id INTEGER NOT NULL,
        type TEXT NOT NULL,
        message TEXT NOT NULL,
        post_id INTEGER,
        actor_user_id INTEGER,
        is_read INTEGER DEFAULT 0,
        created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
        FOREIGN KEY(user_id) REFERENCES users(id),
        FOREIGN KEY(post_id) REFERENCES posts(id),
        FOREIGN KEY(actor_user_id) REFERENCES users(id)
    )`);
});

module.exports = db;
