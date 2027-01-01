function normalizeTheme(theme) {
  if (theme === 'light') return 'lesbian-light';
  if (theme === 'dark') return 'lesbian-dark';
  const allowed = ['lesbian-light', 'lesbian-dark', 'trans-light', 'trans-dark'];
  return allowed.includes(theme) ? theme : 'lesbian-light';
}

function applyTheme(theme) {
  const t = normalizeTheme(theme);
  document.documentElement.setAttribute('data-theme', t);
  localStorage.setItem('theme', t);
  const mode = t.endsWith('-dark') ? 'dark' : 'light';
  const btn = document.getElementById('theme-toggle');
  if (btn) btn.textContent = mode === 'dark' ? 'Light mode' : 'Dark mode';
  const sel = document.getElementById('theme-select');
  if (sel) sel.value = t;
}

function initTheme() {
  // delegate so it works even if nav rerenders
  document.addEventListener('click', (e) => {
    if (e.target && e.target.id === 'theme-toggle') {
      const current = normalizeTheme(document.documentElement.getAttribute('data-theme') || localStorage.getItem('theme'));
      const palette = current.startsWith('trans') ? 'trans' : 'lesbian';
      const mode = current.endsWith('-dark') ? 'light' : 'dark';
      applyTheme(`${palette}-${mode}`);
    }
  });
}

// Apply saved theme immediately to reduce flash
applyTheme(localStorage.getItem('theme') || 'lesbian-light');

async function api(url, options) {
    const res = await fetch(url, options);
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || "Request failed");
    return data;
}

function qs(sel) { return document.querySelector(sel); }
function getParam(name) { return new URLSearchParams(location.search).get(name); }

function getBlacklistedTags() {
    return String(localStorage.getItem('blacklistedTags') || '')
        .split(',')
        .map(t => t.trim().toLowerCase())
        .filter(Boolean);
}

function saveBlacklistedTags(tags) {
    const clean = [...new Set(tags.map(t => String(t).trim().toLowerCase()).filter(Boolean))];
    localStorage.setItem('blacklistedTags', clean.join(','));
    return clean;
}

function getGuestFavorites() {
    try {
        const raw = JSON.parse(localStorage.getItem('guestFavorites') || '[]');
        return Array.isArray(raw) ? raw.map(n => Number(n)).filter(n => Number.isFinite(n)) : [];
    } catch (e) {
        return [];
    }
}

function saveGuestFavorites(ids) {
    const clean = [...new Set(ids.map(n => Number(n)).filter(n => Number.isFinite(n)))];
    localStorage.setItem('guestFavorites', JSON.stringify(clean));
    return clean;
}

function isGuestFavorited(id) {
    return getGuestFavorites().includes(Number(id));
}

function toggleGuestFavorite(id) {
    const n = Number(id);
    const ids = getGuestFavorites();
    const idx = ids.indexOf(n);
    if (idx >= 0) ids.splice(idx, 1);
    else ids.unshift(n); // newest first
    saveGuestFavorites(ids);
    return ids.includes(n);
}

function escapeHtml(s) {
    return String(s).replace(/[&<>"']/g, c => ({
        "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;"
    }[c]));
}

async function loadMe() {
    const me = await api("/api/me");
    const { user, viewAs, realRole } = me;
    const nav = qs("#auth-nav");
    const isPosing = realRole === "admin" && viewAs && viewAs !== "self";
    if (nav) {
        const themeLabel = (normalizeTheme(document.documentElement.getAttribute('data-theme')).endsWith('-dark')) ? 'Light mode' : 'Dark mode';
        const posingBadge = isPosing ? `<span class="pose-badge">Viewing as: ${escapeHtml(viewAs)}</span> <button id="exit-view-btn" type="button">Exit view</button>` : "";
        const displayName = (user && (user.display_name || user.username)) || '';
        const notifLink = (realRole === "admin") ? `<a href="notifications.html" id="notif-link">Notifications</a>` : "";
        nav.innerHTML = user
        ? `<a href="favorites.html">Favorites</a> ${notifLink} <a href="settings.html">Settings</a> <button id="theme-toggle" type="button">${themeLabel}</button> ${posingBadge} <span>Hi, ${escapeHtml(displayName)}${user.role === "admin" ? ' <span class="admin-badge">[Admin]</span>' : ""}${(realRole === "admin" && viewAs === "user") ? ' <span class="muted">(admin testing)</span>' : ""}</span> <button id="logout-btn" type="button">Log out</button>`
        : `<a href="favorites.html">Favorites</a> ${notifLink} <a href="settings.html">Settings</a> <button id="theme-toggle" type="button">${themeLabel}</button> ${posingBadge} <span class="muted">Guest</span> <a href="login.html">Log in</a> <a href="register.html">Register</a>`;
        qs("#logout-btn")?.addEventListener("click", async () => {
            await api("/api/logout", { method: "POST" });
            location.href = "index.html";
        });
        qs("#exit-view-btn")?.addEventListener("click", async () => {
            try {
                await api("/api/admin/view-as", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ mode: "self" }) });
                location.reload();
            } catch (e) { alert(e.message); }
        });

        if (realRole === "admin") {
            api("/api/notifications/unread-count").then(({ count }) => {
                const link = qs("#notif-link");
                if (link && count > 0) link.textContent = `Notifications (${count})`;
            }).catch(() => {});
        }
    }
    return { user, viewAs, realRole };
}

/* --- Index page: tabs, search, list, upload --- */
async function loadPosts(board = "", q = "") {
    const postsEl = qs("#posts");
    if (!postsEl) return;
    const params = new URLSearchParams();
    if (board) params.set("board", board);
    if (q) params.set("q", q);

    const posts = await api("/api/posts?" + params.toString());
    const blacklist = getBlacklistedTags();
    const filtered = posts.filter(p => {
        const tags = String(p.tags || '').split(',').map(t => t.trim().toLowerCase()).filter(Boolean);
        return !tags.some(t => blacklist.includes(t));
    });
    const hiddenCount = posts.length - filtered.length;
    postsEl.innerHTML = (hiddenCount > 0 ? `<p class="panel muted">${hiddenCount} post(s) hidden by tag blacklist.</p>` : '') + filtered.map(p => {
        const preview = (p.body || "").slice(0, 180);
        const suffix = (p.body || "").length > 180 ? "..." : "";
        const imgHtml = p.image_path
            ? `<img src="${p.image_path}" alt="${escapeHtml(p.title)}">`
            : `<div class="no-image">text post</div>`;
        const tags = String(p.tags || '').split(',').map(t => t.trim()).filter(Boolean);
        const tagsHtml = tags.length ? `<div class="tags">${tags.map(t => `<span class="tag">#${escapeHtml(t)}</span>`).join(' ')}</div>` : '';
        const authorName = p.user_display_name || p.username;
        return `
        <article class="card">
        <a href="post.html?id=${p.id}">
        ${imgHtml}
        <div class="meta">
        <h3>${escapeHtml(p.title)}</h3>
        <span class="muted">by ${escapeHtml(authorName)}${p.user_role === "admin" ? ' <span class="admin-badge">[Admin]</span>' : ""} · /${escapeHtml(p.board)}/ · ${new Date(p.created_at).toLocaleString()}</span>
        ${tagsHtml}
        <p class="post-body-preview">${escapeHtml(preview)}${suffix}</p>
        </div>
        </a>
        </article>
        `;
    }).join("") || "<p class=\"panel\">No posts found.</p>";
}

function initIndex() {
    const postsEl = qs("#posts");
    if (!postsEl) return;

    let currentBoard = "";
    let currentQuery = "";

    // Adjust post form based on logged-in role
    loadMe().then(({ user }) => {
        const note = qs("#post-form-note");
        const imageField = qs("#image-field");
        const bodyInput = qs('#post-form textarea[name="body"]');
        const submitBtn = qs("#post-submit");
        if (!user) {
            if (note) note.textContent = "Log in to post. Image uploads are admin-only.";
            if (submitBtn) submitBtn.textContent = "Post (log in required)";
        } else if (user.role === "admin") {
            if (note) note.textContent = "Admin: you can post text or upload an image.";
            if (imageField) imageField.style.display = "block";
            if (submitBtn) submitBtn.textContent = "Post";
        } else {
            if (note) note.textContent = "You can make text posts. Image uploads are admin-only.";
            if (imageField) imageField.style.display = "none";
            if (bodyInput) bodyInput.required = true;
            if (submitBtn) submitBtn.textContent = "Post text";
        }
    });

    document.querySelectorAll(".tab").forEach(tab => {
        tab.addEventListener("click", () => {
            document.querySelectorAll(".tab").forEach(t => t.classList.remove("active"));
            tab.classList.add("active");
            currentBoard = tab.dataset.board || "";
            loadPosts(currentBoard, currentQuery);
        });
    });

    qs("#search-form")?.addEventListener("submit", (e) => {
        e.preventDefault();
        currentQuery = qs("#search-input").value.trim();
        loadPosts(currentBoard, currentQuery);
    });

    qs("#post-form")?.addEventListener("submit", async (e) => {
        e.preventDefault();
        const status = qs("#upload-status");
        status.textContent = "Posting...";
        try {
            const formEl = e.target;
            const fileInput = qs("#image-input");
            const hasFile = fileInput && fileInput.files && fileInput.files.length > 0;

            if (hasFile) {
                const form = new FormData(formEl);
                await api("/api/posts", { method: "POST", body: form });
            } else {
                const payload = {
                    title: formEl.elements["title"].value,
                    board: formEl.elements["board"].value,
                    body: formEl.elements["body"].value,
                    tags: formEl.elements["tags"].value
                };
                await api("/api/posts", {
                    method: "POST",
                    headers: { "Content-Type": "application/json" },
                    body: JSON.stringify(payload)
                });
            }

            formEl.reset();
            status.textContent = "Posted!";
            loadPosts(currentBoard, currentQuery);
        } catch (err) {
            status.textContent = err.message;
        }
    });

    loadPosts();
}

/* --- Post page: details, comments, delete --- */
async function initPostPage() {
    const titleEl = qs("#post-title");
    if (!titleEl) return;

    const id = getParam("id");
    const { user } = await loadMe();
    const post = await api(`/api/posts/${id}`);

    titleEl.textContent = post.title;
    const postImg = qs("#post-image");
    if (post.image_path) {
        postImg.src = post.image_path;
        postImg.alt = post.title;
        postImg.title = "Click to expand";
        postImg.style.display = "";
        postImg.addEventListener("click", () => postImg.classList.toggle("expanded"));
    } else {
        postImg.style.display = "none";
    }
    const adminMark = post.user_role === "admin" ? " [Admin]" : "";
    const authorName = post.user_display_name || post.username;
    qs("#post-meta").textContent =
    `${post.board} · by ${authorName}${adminMark} · ${new Date(post.created_at).toLocaleString()}`;
    qs("#post-body").textContent = post.body || "";

    const bioEl = qs("#author-bio");
    const avatarEl = qs("#author-avatar");
    if (bioEl) bioEl.textContent = post.user_bio || "";
    if (avatarEl) {
        if (post.user_avatar_path) { avatarEl.src = post.user_avatar_path; avatarEl.style.display = "block"; }
        else { avatarEl.removeAttribute('src'); avatarEl.style.display = "none"; }
    }
    const tags = String(post.tags || '').split(',').map(t => t.trim()).filter(Boolean);
    const tagsEl = qs("#post-tags");
    if (tagsEl) {
        tagsEl.innerHTML = tags.length ? tags.map(t => `<span class="tag">#${escapeHtml(t)}</span>`).join(' ') : '';
    }

    const favBtn = qs("#fav-btn");
    if (favBtn && user) {
        favBtn.hidden = false;
        let favorited = false;
        try {
            const ids = await api("/api/favorites/ids");
            favorited = ids.includes(Number(id));
        } catch (e) { /* ignore */ }

        const renderFav = () => {
            favBtn.textContent = favorited ? "Unfavorite" : "Favorite";
            favBtn.classList.toggle("active-fav", favorited);
        };
        renderFav();

        favBtn.addEventListener("click", async () => {
            try {
                if (favorited) {
                    await api(`/api/posts/${id}/favorite`, { method: "DELETE" });
                    favorited = false;
                } else {
                    await api(`/api/posts/${id}/favorite`, { method: "POST" });
                    favorited = true;
                }
                renderFav();
            } catch (err) {
                alert(err.message);
            }
        });
    } else if (favBtn) {
        // Guest favorites (local to this browser)
        favBtn.hidden = false;
        let favorited = isGuestFavorited(id);
        const renderFav = () => {
            favBtn.textContent = favorited ? "Unfavorite (guest)" : "Favorite (guest)";
            favBtn.classList.toggle("active-fav", favorited);
        };
        renderFav();
        favBtn.addEventListener("click", () => {
            favorited = toggleGuestFavorite(id);
            renderFav();
        });
    }

    const editBtn = qs("#edit-btn");
    const editForm = qs("#edit-form");
    const canEdit = user && (user.id === post.user_id || user.role === "admin");
    if (editBtn && editForm && canEdit) {
        editBtn.hidden = false;
        const editTitle = qs("#edit-title");
        const editBoard = qs("#edit-board");
        const editBody = qs("#edit-body");
        const editTags = qs("#edit-tags");
        const editStatus = qs("#edit-status");

        const fillEditForm = () => {
            editTitle.value = post.title || "";
            editBoard.value = post.board || "art";
            editBody.value = post.body || "";
            editTags.value = post.tags || "";
        };

        editBtn.addEventListener("click", () => {
            fillEditForm();
            editForm.hidden = !editForm.hidden;
            editStatus.textContent = "";
        });

        qs("#edit-cancel")?.addEventListener("click", () => {
            editForm.hidden = true;
            editStatus.textContent = "";
        });

        editForm.addEventListener("submit", async (e) => {
            e.preventDefault();
            editStatus.textContent = "Saving...";
            try {
                await api(`/api/posts/${id}`, {
                    method: "PUT",
                    headers: { "Content-Type": "application/json" },
                    body: JSON.stringify({
                        title: editTitle.value,
                        board: editBoard.value,
                        body: editBody.value,
                        tags: editTags.value
                    })
                });
                location.reload();
            } catch (err) {
                editStatus.textContent = err.message;
            }
        });
    }

    const delBtn = qs("#delete-btn");
    if (user && (user.id === post.user_id || user.role === "admin")) {
        delBtn.hidden = false;
        delBtn.addEventListener("click", async () => {
            if (!confirm("Delete this post?")) return;
            try {
                await api(`/api/posts/${id}`, { method: "DELETE" });
                location.href = "index.html";
            } catch (err) {
                alert(err.message);
            }
        });
    }

    async function loadComments() {
        const comments = await api(`/api/posts/${id}/comments`);
        qs("#comments").innerHTML = comments.map(c => {
        const name = c.user_display_name || c.username;
        const avatar = c.user_avatar_path ? `<img class="avatar small comment-avatar" src="${escapeHtml(c.user_avatar_path)}" alt="" style="display:block;">` : '';
        return `
        <div class="comment">
        <div class="who">${avatar}<span>${escapeHtml(name)}${c.user_role === "admin" ? ' <span class="admin-badge">[Admin]</span>' : ""}</span></div>
        <div>${escapeHtml(c.body)}</div>
        </div>`;
        }).join("") || "<p class=\"muted\">No comments yet.</p>";
    }

    qs("#comment-form").addEventListener("submit", async (e) => {
        e.preventDefault();
        const status = qs("#comment-status");
        const body = qs("#comment-body").value.trim();
        try {
            await api(`/api/posts/${id}/comments`, {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({ body })
            });
            qs("#comment-body").value = "";
            status.textContent = "";
            loadComments();
        } catch (err) {
            status.textContent = err.message + " (are you logged in?)";
        }
    });

    loadComments();
}

/* --- Favorites page --- */
async function initFavoritesPage() {
  const favEl = qs("#favorites");
  if (!favEl) return;
  const status = qs("#fav-status");

  const { user } = await loadMe();
  try {
    let posts = [];
    if (user) {
      posts = await api("/api/favorites");
    } else {
      const ids = getGuestFavorites();
      if (!ids.length) {
        favEl.innerHTML = '<p class="panel">No guest favorites yet. Open a post and click "Favorite (guest)".</p>';
        status.textContent = "Guest favorites are saved only on this browser.";
        return;
      }
      const results = await Promise.allSettled(ids.map(id => api(`/api/posts/${id}`)));
      posts = results
        .filter(r => r.status === "fulfilled" && r.value && r.value.id)
        .map(r => r.value);
      status.textContent = "Guest favorites are saved only on this browser.";
    }

    if (!posts.length) {
      favEl.innerHTML = '<p class="panel">No favorites yet. Open a post and click "Favorite".</p>';
      return;
    }

    const blacklist = getBlacklistedTags();
    const filtered = posts.filter(p => {
      const tags = String(p.tags || '').split(',').map(t => t.trim().toLowerCase()).filter(Boolean);
      return !tags.some(t => blacklist.includes(t));
    });
    const hiddenCount = posts.length - filtered.length;
    favEl.innerHTML = (hiddenCount > 0 ? `<p class="panel muted">${hiddenCount} favorite(s) hidden by tag blacklist.</p>` : '') + filtered.map(p => {
      const preview = (p.body || "").slice(0, 180);
      const suffix = (p.body || "").length > 180 ? "..." : "";
      const imgHtml = p.image_path
        ? `<img src="${p.image_path}" alt="${escapeHtml(p.title)}">`
        : `<div class="no-image">text post</div>`;
      const tags = String(p.tags || '').split(',').map(t => t.trim()).filter(Boolean);
      const tagsHtml = tags.length ? `<div class="tags">${tags.map(t => `<span class="tag">#${escapeHtml(t)}</span>`).join(' ')}</div>` : '';
      const authorName = p.user_display_name || p.username;
      return `
      <article class="card">
        <a href="post.html?id=${p.id}">
          ${imgHtml}
          <div class="meta">
            <h3>${escapeHtml(p.title)}</h3>
            <span class="muted">by ${escapeHtml(authorName)}${p.user_role === "admin" ? ' <span class="admin-badge">[Admin]</span>' : ""} · /${escapeHtml(p.board)}/ · ${new Date(p.created_at).toLocaleString()}</span>
            ${tagsHtml}
            <p class="post-body-preview">${escapeHtml(preview)}${suffix}</p>
          </div>
        </a>
      </article>
    `;
    }).join("");
  } catch (err) {
    status.textContent = err.message;
  }
}

/* --- Auth pages --- */
function initAuth() {
    qs("#login-form")?.addEventListener("submit", async (e) => {
        e.preventDefault();
        const form = new FormData(e.target);
        try {
            await api("/api/login", {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({
                    username: form.get("username"),
                                     password: form.get("password")
                })
            });
            location.href = "index.html";
        } catch (err) {
            qs("#auth-msg").textContent = err.message;
        }
    });

    qs("#register-form")?.addEventListener("submit", async (e) => {
        e.preventDefault();
        const form = new FormData(e.target);
        try {
            await api("/api/register", {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({
                    username: form.get("username"),
                    email: form.get("email"),
                    password: form.get("password")
                })
            });
            location.href = "index.html";
        } catch (err) {
            qs("#auth-msg").textContent = err.message;
        }
    });
}

async function initVerifyPage() {
    const msg = qs("#verify-msg");
    if (!msg) return;
    const token = getParam("token");
    if (!token) { msg.textContent = "Missing verification token."; return; }
    try {
        const data = await api("/api/verify-email", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ token })
        });
        msg.textContent = data.alreadyVerified ? "Email is already verified." : "Email verified successfully.";
    } catch (err) {
        msg.textContent = err.message;
    }
}

async function initNotificationsPage() {
    const page = qs("#notifications-page");
    if (!page) return;
    const list = qs("#notifications-list");
    const status = qs("#notifs-status");
    const { realRole } = await loadMe();
    if (realRole !== "admin") {
        status.textContent = "Admin only.";
        list.innerHTML = '<p class="muted">You must be an admin to view notifications.</p>';
        return;
    }

    async function loadNotifications() {
        try {
            const items = await api("/api/notifications");
            if (!items.length) {
                list.innerHTML = '<p class="muted">No notifications yet.</p>';
                return;
            }
            list.innerHTML = items.map(n => {
                const actor = n.actor_display_name || n.actor_username || "Someone";
                const when = n.created_at ? new Date(n.created_at).toLocaleString() : "";
                const unreadClass = n.is_read ? "" : " unread";
                const link = n.post_id ? `<a href="post.html?id=${n.post_id}">View post</a>` : "";
                return `
                  <div class="notif${unreadClass}">
                    <div class="notif-msg">${escapeHtml(n.message)}</div>
                    <div class="muted">${escapeHtml(actor)} · ${escapeHtml(when)} ${link}</div>
                  </div>`;
            }).join("");
        } catch (err) {
            status.textContent = err.message;
        }
    }

    qs("#mark-notifs-read")?.addEventListener("click", async () => {
        try {
            await api("/api/notifications/mark-read", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({}) });
            status.textContent = "Marked as read.";
            loadNotifications();
            // refresh nav count
            loadMe();
        } catch (err) {
            status.textContent = err.message;
        }
    });

    loadNotifications();
}

function initSettingsPage() {
    const settingsEl = qs("#settings-page");
    if (!settingsEl) return;

    const themeSelect = qs("#theme-select");
    const msg = qs("#settings-msg");
    if (themeSelect) {
        themeSelect.value = normalizeTheme(localStorage.getItem("theme") || "lesbian-light");
        themeSelect.addEventListener("change", () => {
            applyTheme(themeSelect.value);
            msg.textContent = "Theme saved.";
        });
    }

    const logoutBtn = qs("#settings-logout");
    logoutBtn?.addEventListener("click", async () => {
        try { await api("/api/logout", { method: "POST" }); } catch (e) {}
        location.href = "index.html";
    });

    // Password change
    qs("#password-form")?.addEventListener("submit", async (e) => {
        e.preventDefault();
        const pmsg = qs("#password-msg");
        const form = e.target;
        try {
            await api("/api/change-password", {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({
                    currentPassword: form.elements["currentPassword"].value,
                    newPassword: form.elements["newPassword"].value
                })
            });
            form.reset();
            pmsg.textContent = "Password changed.";
        } catch (err) {
            pmsg.textContent = err.message;
        }
    });

    // Tag blacklist
    const blInput = qs("#blacklist-input");
    const blMsg = qs("#blacklist-msg");
    if (blInput) blInput.value = getBlacklistedTags().join(", ");
    qs("#blacklist-form")?.addEventListener("submit", (e) => {
        e.preventDefault();
        const saved = saveBlacklistedTags(String(blInput.value || "").split(","));
        blInput.value = saved.join(", ");
        blMsg.textContent = saved.length ? `Blacklist saved (${saved.length} tag(s)).` : "Blacklist cleared.";
    });

    // Profile
    qs("#profile-form")?.addEventListener("submit", async (e) => {
        e.preventDefault();
        const msgEl = qs("#profile-msg");
        try {
            await api("/api/profile", {
                method: "PUT",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({
                    display_name: qs("#display-name").value,
                    bio: qs("#bio").value
                })
            });
            msgEl.textContent = "Profile saved.";
        } catch (err) {
            msgEl.textContent = err.message;
        }
    });

    qs("#avatar-form")?.addEventListener("submit", async (e) => {
        e.preventDefault();
        const msgEl = qs("#profile-msg");
        const input = qs("#avatar-input");
        if (!input.files || !input.files[0]) { msgEl.textContent = "Choose an image first."; return; }
        try {
            const form = new FormData();
            form.append("avatar", input.files[0]);
            const data = await api("/api/profile/avatar", { method: "POST", body: form });
            const prev = qs("#profile-avatar-preview");
            if (prev && data.avatar_path) { prev.src = data.avatar_path + "?t=" + Date.now(); prev.style.display = "block"; }
            msgEl.textContent = "Avatar updated.";
            input.value = "";
        } catch (err) {
            msgEl.textContent = err.message;
        }
    });

    qs("#remove-avatar-btn")?.addEventListener("click", async () => {
        const msgEl = qs("#profile-msg");
        try {
            await api("/api/profile/avatar", { method: "DELETE" });
            const prev = qs("#profile-avatar-preview");
            if (prev) { prev.removeAttribute('src'); prev.style.display = "none"; }
            msgEl.textContent = "Avatar removed.";
        } catch (err) {
            msgEl.textContent = err.message;
        }
    });

    // Email
    qs("#email-form")?.addEventListener("submit", async (e) => {
        e.preventDefault();
        const msgEl = qs("#email-status");
        const linkEl = qs("#email-dev-link");
        if (linkEl) linkEl.textContent = "";
        try {
            const data = await api("/api/account/email", {
                method: "PUT",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({ email: qs("#email-input").value })
            });
            if (!data.email) {
                msgEl.textContent = "Email removed.";
            } else {
                msgEl.textContent = "Email saved (unverified). You can send a verification link.";
            }
        } catch (err) {
            msgEl.textContent = err.message;
        }
    });

    qs("#send-verification-btn")?.addEventListener("click", async () => {
        const msgEl = qs("#email-status");
        const linkEl = qs("#email-dev-link");
        if (linkEl) linkEl.textContent = "";
        try {
            const data = await api("/api/account/email/send-verification", { method: "POST" });
            if (data.alreadyVerified) {
                msgEl.textContent = "Email is already verified.";
            } else {
                msgEl.textContent = data.verification?.delivered ? "Verification email sent." : "Verification link generated (check server console or link below).";
                if (data.verification?.devLink) {
                    linkEl.innerHTML = `Dev link: <a href="${data.verification.devLink}">${data.verification.devLink}</a>`;
                }
            }
        } catch (err) {
            msgEl.textContent = err.message;
        }
    });

    loadMe().then(({ user, viewAs, realRole }) => {
        const info = qs("#account-info");
        if (!info) return;
        if (!user) {
            const posing = realRole === "admin" && viewAs === "guest";
            info.innerHTML = posing
                ? '<p class="muted">You are posing as a <strong>guest</strong> (admin session still active).</p>'
                : '<p class="muted">You are not logged in. <a href="login.html">Log in</a> or <a href="register.html">register</a>.</p>';
            if (logoutBtn) logoutBtn.style.display = posing ? "" : "none";
            const pf = qs("#password-form");
            if (pf) pf.style.display = "none";
            const prof = qs("#profile-form");
            const av = qs("#avatar-form");
            if (prof) prof.style.display = "none";
            if (av) av.style.display = "none";
            const prev = qs("#profile-avatar-preview");
            if (prev) prev.style.display = "none";
        } else {
            const posingNote = (realRole === "admin" && viewAs === "user") ? ' <span class="muted">(posing as normal user)</span>' : '';
            const display = user.display_name ? escapeHtml(user.display_name) : '<span class="muted">(none)</span>';
            const emailText = user.email ? escapeHtml(user.email) : '<span class="muted">(none)</span>';
            const verifiedText = user.email ? (user.email_verified ? '<span class="verified-badge">Verified</span>' : '<span class="muted">Unverified</span>') : '';
            info.innerHTML = `<p><strong>Username:</strong> ${escapeHtml(user.username)}</p>
                              <p><strong>Display name:</strong> ${display}</p>
                              <p><strong>Email:</strong> ${emailText} ${verifiedText}</p>
                              <p><strong>Role:</strong> ${escapeHtml(user.role)}${user.role === "admin" ? ' <span class="admin-badge">[Admin]</span>' : ""}${posingNote}</p>`;

            const dn = qs("#display-name");
            const bio = qs("#bio");
            if (dn) dn.value = user.display_name || "";
            if (bio) bio.value = user.bio || "";
            const prev = qs("#profile-avatar-preview");
            if (prev) {
                if (user.avatar_path) { prev.src = user.avatar_path; prev.style.display = "block"; }
                else { prev.removeAttribute('src'); prev.style.display = "none"; }
            }
            const emailInput = qs("#email-input");
            if (emailInput) emailInput.value = user.email || "";
        }

        const adminTools = qs("#admin-tools");
        if (adminTools && realRole === "admin") {
            adminTools.hidden = false;
            const msg = qs("#view-as-msg");
            const setView = async (mode) => {
                try {
                    await api("/api/admin/view-as", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ mode }) });
                    location.reload();
                } catch (err) {
                    msg.textContent = err.message;
                }
            };
            qs("#view-as-user")?.addEventListener("click", () => setView("user"));
            qs("#view-as-guest")?.addEventListener("click", () => setView("guest"));
            qs("#view-as-self")?.addEventListener("click", () => setView("self"));
        }
    });
}

document.addEventListener("DOMContentLoaded", () => {
    initTheme();

    const isPostPage = !!qs("#post-title");
    const isIndexPage = !!qs("#posts");
    const isFavoritesPage = !!qs("#favorites");
    const isSettingsPage = !!qs("#settings-page");
    const isVerifyPage = !!qs("#verify-msg");
    const isNotificationsPage = !!qs("#notifications-page");

    // loadMe() is called by initPostPage/initFavoritesPage/initSettingsPage/initNotificationsPage when needed; call it for other pages.
    if (!isPostPage && !isFavoritesPage && !isSettingsPage && !isNotificationsPage) loadMe();
    if (isIndexPage) initIndex();
    if (isPostPage) initPostPage();
    if (isFavoritesPage) initFavoritesPage();
    if (isSettingsPage) initSettingsPage();
    if (isVerifyPage) initVerifyPage();
    if (isNotificationsPage) initNotificationsPage();
    initAuth();
});
