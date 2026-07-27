# INFI-BOARD 🎓

> Smart interactive whiteboard — PDF annotation, AI assistant, drawing tools.  
> **A product of INFI-VERSE** | Built by Soham

---

## 🚀 Cloudflare Pages Deployment

### Step 1 — GitHub mein push karo

```bash
git init
git add .
git commit -m "Initial commit"
git branch -M main
git remote add origin https://github.com/YOUR_USERNAME/infi-board.git
git push -u origin main
```

> ⚠️ `env.js` is in `.gitignore` — real API keys GitHub pe nahi jayenge.

---

### Step 2 — Cloudflare Pages connect karo

1. [dash.cloudflare.com](https://dash.cloudflare.com) → **Pages** → **Create a project**
2. **Connect to Git** → apna `infi-board` repo select karo
3. **Build settings:**
   - Framework preset: **None**
   - Build command: *(blank)*
   - Build output directory: `/` (root)
4. **Save and Deploy**

---

### Step 3 — Environment Variables add karo (API keys)

Cloudflare Pages Dashboard → **Settings** → **Environment variables** → Add:

| Variable | Value |
|---|---|
| `OPENROUTER_API_KEY` | `sk-or-v1-xxxx...` (your real key) |
| `TELEGRAM_BOT_TOKEN` | *(optional)* |
| `TELEGRAM_CHAT_ID` | *(optional)* |

> The `_worker.js` Edge Worker injects these into `env.js` at runtime.  
> This way your API key never goes to GitHub!

---

### Step 4 — Redeploy

After adding env vars, click **Retry deployment** in Cloudflare dashboard.

Your app will be live at: `https://infi-board.pages.dev`

---

## 📁 Project Structure

```
├── index.html               ← Main app (46 KB)
├── AI.html                  ← INFI-AI Assistant
├── env.js                   ← ⚠️ LOCAL ONLY — in .gitignore
├── env.js.template          ← ✅ Template — commit this to GitHub
├── sw.js                    ← Service Worker (offline/PWA)
├── _headers                 ← Cloudflare Pages headers (CSP, caching)
├── _worker.js               ← Cloudflare Edge Worker (env injection)
├── styles/
│   └── styles.css           ← All CSS (177 KB)
├── js/
│   └── app.js               ← All JavaScript (460 KB, defer loaded)
└── assets/
    └── images/
        └── default_slide_bg.jpg
```

---

## 💻 Local Development

```bash
npx serve -l 3000 .
# Open: http://localhost:3000
```

---

## ⚠️ Important Notes

- **`env.js` is gitignored** — never commit your real API key
- **Hard refresh** after deploying: `Ctrl+Shift+R` (clears service worker cache)
- **Service Worker** auto-updates when `sw.js` changes (cache version bumped to v2)