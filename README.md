<div align="center">

<img src="assets/logo-512.png" alt="INFI-BOARD Logo" width="160" />

# ♾️ INFI-BOARD

### **Free Online HTML5 Digital Whiteboard, Smart Board PDF & PowerPoint Annotation App**

*A free, offline-first PWA digital whiteboard built by **INFI-VERSE** with pure HTML5 Canvas, CSS3 & Vanilla ES6+ — delivering 60fps ultra-smooth ink, smart board PDF & PPTX annotation, 3D geometry, and interactive flat panel (IFP) classroom tools with zero build steps.*

<p>
  <a href="https://infi-board.pages.dev/">
    <img src="https://img.shields.io/badge/Launch_Live_App-infi--board.pages.dev-2563EB?style=for-the-badge&logo=googlechrome&logoColor=white" alt="Launch INFI-BOARD Live Web App" />
  </a>
  <a href="https://infi-board.pages.dev/features/">
    <img src="https://img.shields.io/badge/Features_%26_Guide-Explore_Tools-0EA5E9?style=for-the-badge&logo=bookstack&logoColor=white" alt="INFI-BOARD Features and Classroom Guide" />
  </a>
  <a href="https://github.com/soham809/INFI-BOARD">
    <img src="https://img.shields.io/badge/GitHub-soham809%2FINFI--BOARD-111827?style=for-the-badge&logo=github&logoColor=white" alt="INFI-BOARD GitHub Repository" />
  </a>
</p>

<p>
  <img src="https://img.shields.io/badge/INFI--VERSE-Product-2563EB?style=for-the-badge&logo=sparkles&logoColor=white" alt="INFI-VERSE Product" />
  <img src="https://img.shields.io/badge/HTML5-Canvas_60fps-E34F26?style=for-the-badge&logo=html5&logoColor=white" alt="HTML5 Canvas" />
  <img src="https://img.shields.io/badge/CSS3-Glassmorphism-1572B6?style=for-the-badge&logo=css3&logoColor=white" alt="CSS3" />
  <img src="https://img.shields.io/badge/JavaScript-ES6%2B_Vanilla-F7DF1E?style=for-the-badge&logo=javascript&logoColor=black" alt="JavaScript ES6+" />
  <img src="https://img.shields.io/badge/PWA-Offline_Ready-06B6D4?style=for-the-badge&logo=pwa&logoColor=white" alt="PWA Offline Ready" />
  <img src="https://img.shields.io/badge/Zero_Build-Instant_Run-10B981?style=for-the-badge&logo=rocket&logoColor=white" alt="Zero Build" />
</p>

<p>
  <strong>🌐 Live App:</strong> <a href="https://infi-board.pages.dev/">https://infi-board.pages.dev/</a> •
  <strong>📘 Classroom Guide:</strong> <a href="https://infi-board.pages.dev/features/">https://infi-board.pages.dev/features/</a> •
  <strong>💻 Source Code:</strong> <a href="https://github.com/soham809/INFI-BOARD">GitHub Repo</a>
</p>

<p>
  <a href="#-overview">🌟 Overview</a> •
  <a href="#-drawing--inking-studio">🎨 Drawing Studio</a> •
  <a href="#-shapes--3d-geometry">📐 Geometry</a> •
  <a href="#-classroom-utilities-suite">🧰 Classroom Tools</a> •
  <a href="#-architecture--performance">⚡ Architecture</a> •
  <a href="#-keyboard-shortcuts">🔑 Shortcuts</a> •
  <a href="#-getting-started">🚀 Quick Start</a> •
  <a href="#-seo--project-documentation">📑 Docs</a>
</p>

</div>

---

## 🌟 Overview

**INFI-BOARD** (by **INFI-VERSE**) is a **free online HTML5 digital whiteboard** and **smart board PDF & PowerPoint annotation app** engineered specifically as **interactive flat panel (IFP) teaching software**, while running seamlessly on **Android Smart TVs**, **stylus tablets / iPads**, and **desktop browsers**.

Designed with **zero build tools** and deployed as an **offline-first PWA** with full Service Worker caching, INFI-BOARD turns any browser or smart board into an instant classroom studio featuring 60fps multi-touch ink, multi-page PDF & PowerPoint (`.pptx`) annotation, **3D geometry & classroom tools**, and local session persistence. Try the live web app immediately at **[https://infi-board.pages.dev/](https://infi-board.pages.dev/)** or explore the full tool reference at **[https://infi-board.pages.dev/features/](https://infi-board.pages.dev/features/)**.

<table>
  <tr>
    <td width="50%" valign="top">
      <h3>🎯 Built for Live Teaching</h3>
      <ul>
        <li><b>Multi-Touch &amp; Stylus Ready</b> — Simultaneous writers, Stylus-Only mode, and Finger Writing toggle.</li>
        <li><b>Palm Rejection &amp; Prediction</b> — Predictive tip trajectory minimizes stroke lag on large touchscreens.</li>
        <li><b>Multi-Format Boards</b> — White, Green Chalkboard, Black Board, Ruled, Grid, Dot Grid, or Custom Colour/Image backgrounds.</li>
      </ul>
    </td>
    <td width="50%" valign="top">
      <h3>⚡ Engineered for Speed</h3>
      <ul>
        <li><b>Dual-Canvas Pipeline</b> — Separates committed strokes from live 60fps pointer gestures.</li>
        <li><b>Low-Spec Hardware Mode</b> — Automatically optimizes shadows, blurs, and virtual caches for 2GB/4GB Android IFPs.</li>
        <li><b>Offline-First PWA</b> — Installable from Chrome/Edge with precached shell &amp; CDN eviction limits.</li>
      </ul>
    </td>
  </tr>
</table>

---

## 🎨 Drawing & Inking Studio

The floating **Paintbrush Studio** (`#drawPopover`) pairs a distraction-free dark glass UI with expressive digital ink engines:

### 🖌️ 6 Specialized Brush Styles

| Badge | Brush | Visual Style & Ideal Classroom Use |
| :--- | :--- | :--- |
| ![Pen](https://img.shields.io/badge/01-Smooth_Pen-0284C7?style=flat-square) | **Smooth Pen** | Crisp, anti-aliased continuous digital ink with predictive tip smoothing |
| ![Flat](https://img.shields.io/badge/02-Flat_Brush-0EA5E9?style=flat-square) | **Flat Brush** | Calligraphic chisel-tip stroke with directional angle modulation |
| ![Marker](https://img.shields.io/badge/03-Marker-A855F7?style=flat-square) | **Marker / Highlighter** | Semi-transparent multiply-blend ink for emphasizing PDF text & diagrams |
| ![Chinese](https://img.shields.io/badge/04-Chinese_Brush-B45309?style=flat-square) | **Chinese Calligraphy** | Sinusoidal pressure sensitivity with double-pass tapered ink tails |
| ![Chalk](https://img.shields.io/badge/05-Chalk-64748B?style=flat-square) | **Blackboard Chalk** | Textured, stippled chalk grain — shines on Green & Black board themes |
| ![Laser](https://img.shields.io/badge/06-Laser_Pointer-EF4444?style=flat-square) | **Laser Pointer** | Glowing particle trail with adjustable decay timer (`200ms` – `4000ms`) |

### 🌈 Color Studio, Sliders & Stamps
* **18 Vibrant Quick Swatches** + **Interactive HSV Color Wheel** + **Live Hex Preview** + **"Pick from Board" Eyedropper**.
* **Precision Controls**: Live stroke size (`1px`–`46px` with preview dot), opacity (`5%`–`100%`), and laser trail duration.
* **Emoji & Sticker Mode**: Dedicated one-tap emoji stamp tray integrated right inside the Draw Studio.

---

## 📐 Shapes & 3D Geometry

Unified inside the **Shapes & Lines Studio** with three dedicated icon-grid tabs:

<details open>
<summary><b>Click to explore all 41 built-in geometric primitives & connectors</b></summary>
<br />

| Category | Count | Included Shapes & Styles |
| :--- | :---: | :--- |
| ![2D](https://img.shields.io/badge/2D_Shapes-16_Primitives-38BDF8?style=flat-square) | **16** | Rectangle, Rounded Rectangle, Square, Circle, Ellipse / Oval, Equilateral Triangle, Right Triangle, Diamond / Rhombus, Parallelogram, Trapezoid, Pentagon, Hexagon, Octagon, Star, Heart, Cross / Plus |
| ![3D](https://img.shields.io/badge/3D_Models-12_Solids-8B5CF6?style=flat-square) | **12** | Cube, Cuboid, Sphere, Hemisphere, Cylinder, Cone, Frustum, Square Pyramid, Tetrahedron, Triangular Prism, Hexagonal Prism, Octahedron |
| ![Lines](https://img.shields.io/badge/Lines_%26_Arrows-13_Connectors-10B981?style=flat-square) | **13** | Straight Line, Arrow, Double Arrow, Dotted, Dotted Arrow, Dotted Double Arrow, Dashed, Dashed Arrow, Dashed Double Arrow, Curved Line, Curved Arrow, Step / Elbow Line, Dimension / Measure Line |

</details>

---

## 🛡️ Smart Eraser, Lasso & Floating Object Editor

### ✂️ Intelligent Selection & Manipulation
* **Ray-Casting Lasso Selection**: Freehand lasso accurately selects strokes, shapes, text boxes, images, and cutouts inside the drawn loop.
* **Floating Vertical Object Editor**: Anchors cleanly beside active selections with quick controls:
  * **Style**: Fill color, border color, stroke width, flip horizontal/vertical, and line arrow/dash toggles.
  * **Transform**: Scale smaller/larger, rotate (`-15°` / `+15°`), directional nudging, and **Ink → Text** conversion for freehand writing.
  * **Arrange**: Align (`Left`, `Mid`, `Right`, `Top`, `Middle`, `Base`), Distribute (`Spread X` / `Spread Y`), Layer ordering (`Front`, `Back`, `Up`, `Down`), Group/Ungroup, Lock/Unlock, Copy, Paste, and Duplicate.
* **Draw Over Image Mode**: Dedicated toggle for annotating directly on top of placed images without accidentally dragging them.

### 🧹 Protected Eraser Engine
* **Precision Ink Splitting**: Slices freehand ink strokes along the exact eraser path.
* **Shape & Media Immunity**: 2D/3D shapes, lines, images, and text objects are protected from accidental pen erasing.
* **One-Tap Clear Slide**: Full-slide wipe inside the eraser popover with Undo history safety.

---

## 📄 Multi-Format Teaching & Slide Management

* **📚 PDF & PowerPoint Import**: Open multi-page `.pdf` textbooks/worksheets (via `PDF.js`) and `.pptx` presentations (via `JSZip`).
* **🎬 Rich Media Canvas**: Embed local **Images**, **Video**, and **Audio** clips directly onto slides.
* **🗂️ Virtualized Slide Navigator**: Collapsible right-hand sidebar (`PAGES`) with IntersectionObserver lazy thumbnails, slide reordering, duplication, deletion, and blank slide insertion.
* **🕰️ Version History & Preview Mode**: Name slide snapshots, preview past versions in a read-only banner, and restore with one click.
* **☁️ Export & INFI-CLOUD**: Flatten and export annotated multi-page sessions to high-resolution **PDF** (`jsPDF`), or sync via **INFI-CLOUD**.

---

## 🧰 Classroom Utilities Suite

All **15 interactive teaching instruments** live inside the sidebar **Tools** tab as draggable floating widgets:

<div align="center">

| Instrument | Purpose | Instrument | Purpose | Instrument | Purpose |
| :---: | :--- | :---: | :--- | :---: | :--- |
| 🌐 **Web Search** | Multi-tab mini browser & diagram pinning | 📈 **Graph Plotter** | Desmos-style multi-function math plotter | 🧮 **Scientific Calc** | Full scientific calculator on canvas |
| 📐 **Protractor** | Interactive angle measurement tool | 📏 **Ruler** | Draggable & rotatable straightedge | 🧭 **Compass** | Precision circle & arc construction |
| 🔺 **Set-Square** | Right-angle geometry drafting tool | ⏱️ **Timer / Watch** | Countdown timer & stopwatch widget | 🔦 **Spotlight** | Focus audience attention on key regions |
| 🎭 **Screen Curtain** | Reveal slide content progressively | 📝 **Sticky Notes** | Movable classroom reminder cards | 📱 **QR Generator** | Instant scannable QR codes for links |
| 🎲 **Dice / Random** | Gamified classroom randomizer | ⊞ **Graph / Grid** | Toggleable grid & coordinate overlays | 🔍 **Magnifier Lens** | Zoom into tiny formulas & PDF details |

</div>

---

## ⚡ Architecture & Performance

INFI-BOARD uses a modular vanilla architecture designed to sustain 60fps even on memory-constrained Android smart boards:

```mermaid
flowchart LR
    A["👆 Touch / Stylus Input"] --> B["🎯 Dual-Canvas Engine<br/>(canvas-engine.js)"]
    B --> C["🖼️ Base Strokes Cache"]
    B --> D["⚡ Live 60fps Draw Canvas"]
    E["📄 PDF / PPTX Loader<br/>(pdf-loader.js)"] --> F["🧠 Virtual PDF Cache<br/>(pdf-cache.js)"]
    F --> G["🖼️ pdfCanvas Layer"]
    H["🗂️ Slide Sidebar"] --> I["👁️ IntersectionObserver<br/>(thumbnails.js)"]
    J["⚙️ Memory Manager<br/>(memory-manager.js)"] -.->|"Idle GC & Blob Release"| F
    K["📡 Service Worker<br/>(sw.js)"] -->|"Offline Precache & CDN Cap"| L["💾 LocalStorage & PWA"]

    style A fill:#2563eb,stroke:#60a5fa,color:#fff
    style B fill:#0ea5e9,stroke:#38bdf8,color:#fff
    style F fill:#8b5cf6,stroke:#a78bfa,color:#fff
    style K fill:#10b981,stroke:#34d399,color:#fff
```

### 📁 Directory Structure

```text
INFI-BOARD/
├── assets/
│   ├── INFI-BOARD.png               # Primary brand mark
│   ├── INFI-BOARD-transparent.png   # Transparent logo asset
│   ├── icon-192.png                 # Square 192x192 PWA & favicon icon
│   ├── icon-512.png                 # Square 512x512 PWA & maskable icon
│   ├── logo-512.png                 # Splash & high-res brand asset
│   ├── logo-192.png                 # Compact brand mark
│   ├── logo.png                     # Standard web logo
│   └── og-image.png                 # 1200x630 Open Graph & social preview card
├── css/
│   ├── app.css                      # Core smart-board UI, glass docks & popovers
│   ├── onboarding.css               # Classroom onboarding & session styles
│   ├── animations.css               # Fluid transitions & keyframes
│   └── performance.css              # Low-spec device (body.perf-mode) overrides
├── docs/
│   ├── SEO_AUDIT.md                 # Before-and-after technical & on-page SEO audit
│   └── EXTERNAL_SEO_ACTION_PLAN.md  # GSC, GitHub metadata & off-page discoverability plan
├── features/
│   └── index.html                   # Crawlable Features, Tools & Classroom Guide (/features/)
├── functions/
│   └── api/
│       └── cloud/
│           └── [[path]].js          # Authenticated Cloudflare Pages INFI-CLOUD proxy
├── js/
│   ├── app.js                       # Core controller, brushes, tools & widgets
│   ├── annotation/
│   │   └── canvas-engine.js         # rAF-throttled dual-canvas rendering pipeline
│   ├── pdf/
│   │   ├── pdf-loader.js            # PDF.js worker & document initialization
│   │   └── pdf-cache.js             # Virtualized 1–3 page render cache & cleanup
│   ├── performance/
│   │   ├── dom-cache.js             # Cached DOM selector lookups
│   │   └── memory-manager.js        # Canvas disposal & idle garbage collection
│   ├── ui/
│   │   └── thumbnails.js            # IntersectionObserver lazy slide thumbnails
│   └── utils/
│       ├── constants.js             # Default canvas sizes, palettes & board themes
│       ├── helpers.js               # Math & formatting helpers
│       └── storage.js               # Safe JSON LocalStorage wrapper
├── scripts/
│   └── verify-seo.py                # Automated technical SEO, asset & Chromium audit
├── .env.example                     # Environment variable template for INFI-CLOUD
├── .gitignore                       # Ignores local secrets, caches & build files
├── 404.html                         # Custom branded 404 page (noindex, nofollow)
├── _headers                         # Cloudflare Pages security, cache & header rules
├── env.js                           # Runtime API & environment configuration
├── index.html                       # Single-page smart-board layout
├── INFI-BOARD.png                   # Root brand banner image
├── LICENSE                          # MIT License
├── manifest.webmanifest             # Static W3C Web App Manifest for PWA & crawlers
├── README.md                        # Project documentation
├── robots.txt                       # Search engine crawl rules & sitemap pointer
├── sitemap.xml                      # Canonical XML sitemap (/ and /features/)
└── sw.js                            # Service Worker (offline shell + capped CDN cache)
```

---

## 🔑 Keyboard Shortcuts

| Shortcut | Action | Shortcut | Action |
| :--- | :--- | :--- | :--- |
| <kbd>Ctrl</kbd> + <kbd>Z</kbd> / <kbd>⌘</kbd> + <kbd>Z</kbd> | Undo last action | <kbd>P</kbd> | Switch to **Pen** |
| <kbd>Ctrl</kbd> + <kbd>Y</kbd> / <kbd>⌘</kbd> + <kbd>Y</kbd> | Redo action | <kbd>H</kbd> | Switch to **Highlighter** |
| <kbd>Ctrl</kbd> + <kbd>C</kbd> / <kbd>⌘</kbd> + <kbd>C</kbd> | Copy selected object(s) | <kbd>E</kbd> | Switch to **Eraser** |
| <kbd>Ctrl</kbd> + <kbd>X</kbd> / <kbd>⌘</kbd> + <kbd>X</kbd> | Cut selected object(s) | <kbd>L</kbd> | Switch to **Line** tool |
| <kbd>Ctrl</kbd> + <kbd>V</kbd> / <kbd>⌘</kbd> + <kbd>V</kbd> | Paste copied object(s) | <kbd>F</kbd> | Toggle **Fullscreen** |
| <kbd>←</kbd> / <kbd>→</kbd> | Previous / Next slide | <kbd>Esc</kbd> | Close sidebar / Exit Draw Over Image |

---

## 🚀 Getting Started

Use INFI-BOARD online right away at **[https://infi-board.pages.dev/](https://infi-board.pages.dev/)**, or run it locally in seconds with zero bundlers or build steps:

### Option 1 — Local HTTP Server *(Recommended for PWA & Service Worker)*

```bash
# Using Python 3
python3 -m http.server 8080

# Or using Node.js
npx http-server -p 8080
```

Open **`http://localhost:8080`** in **Chrome**, **Edge**, or **Brave**, then click **Install App** to run INFI-BOARD as a standalone desktop/tablet smart-board app.

### Option 2 — Direct Browser Launch
Simply open `index.html` directly in any modern browser to start drawing, importing PDFs, and presenting immediately.

### Option 3 — Cloudflare Pages Deployment *(with Optional INFI-CLOUD Sync)*
1. Deploy this repository directly to **Cloudflare Pages** (no build command needed; publish directory is `.`).
2. Under **Settings → Environment variables**, add the secrets defined in [.env.example](.env.example):
   * `INFI_CLOUD_API_BASE` — Upstream cloud API origin URL
   * `INFI_CLOUD_BOT_TOKEN` — Cloud sync bot token
   * `INFI_CLOUD_CHANNEL_ID` — Target cloud channel ID
   * `INFI_CLOUD_API_KEY` — Your custom access key required by [functions/api/cloud/[[path]].js](functions/api/cloud/%5B%5Bpath%5D%5D.js)
3. When triggering a cloud upload or sync in the browser, enter `INFI_CLOUD_API_KEY` once when prompted.

---

## 🔒 Privacy & Local-First Design

* **💾 Local Session Storage**: Drawings, slides, and imported PDFs stay inside your browser's local memory and `localStorage` by default.
* **🚫 Zero Analytics Trackers**: No third-party ad trackers or hidden telemetry.
* **🌐 Optional Cloud Sync**: When deployed to Cloudflare Pages with [functions/api/cloud/[[path]].js](functions/api/cloud/%5B%5Bpath%5D%5D.js), all `/api/cloud/*` endpoints require `INFI_CLOUD_API_KEY` (`X-INFI-Cloud-Key` or `Authorization: Bearer <key>`), block cross-origin requests, and pin `chat_id` on the server.

---

## 📑 SEO & Project Documentation

* **[Before-and-After SEO Audit Checklist](docs/SEO_AUDIT.md)** — Full mapping of technical SEO, on-page/semantic HTML, and repository discoverability gaps to verified workspace fixes.
* **[External SEO & Off-Page Action Plan](docs/EXTERNAL_SEO_ACTION_PLAN.md)** — Post-deploy header checks, Google Search Console setup for `https://infi-board.pages.dev/`, GitHub repository metadata/topics for `https://github.com/soham809/INFI-BOARD`, and brand disambiguation strategy.

---

## 📄 License

Distributed under the **MIT License**. See [LICENSE](LICENSE) for full terms.

---

<div align="center">

**Designed & Created by SOHAM**  
*A product of **INFI-VERSE***

<p>
  <a href="https://infi-board.pages.dev/">Live App</a> •
  <a href="https://infi-board.pages.dev/features/">Features &amp; Guide</a> •
  <a href="https://github.com/soham809/INFI-BOARD">GitHub Repository</a>
</p>

<img src="https://img.shields.io/badge/Made_with-%E2%9D%A4%EF%B8%8F_for_Educators-EC4899?style=for-the-badge" alt="Made for Educators" />

</div>
