# 🎓 INFI-BOARD

> **Next-Generation Smart Digital Whiteboard & Interactive Classroom Presentation Suite**  
> *A high-performance, PWA-enabled interactive whiteboard designed for modern interactive flat panels (IFPs), tablets, and desktop browsers. Built by INFI-VERSE.*

---

## 🌟 Overview

**INFI-BOARD** is a modern, responsive, and feature-rich digital smart-board and PDF teaching suite. Engineered with vanilla web standards (HTML5 Canvas, CSS3, JavaScript ES6+), it delivers buttery-smooth 60fps drawing, comprehensive PDF annotation, multi-touch gesture support, and smart classroom presentation tools—with **zero mandatory cloud dependencies** and **full offline support**.

Whether deployed on classroom interactive flat panels (Android/Windows IFP), iPads, stylus tablets, or desktop web browsers, INFI-BOARD provides an intuitive interface tailored for educators, lecturers, and visual presenters.

---

## 🚀 Key Features

### 1. ✍️ Professional Drawing & Inking Engine
* **Multi-Touch & Simultaneous Writers**: Supports multiple students or teachers writing simultaneously on multi-touch screens.
* **Palm Rejection & Natural Palm Erasing**: Automatically distinguishes between stylus tips and palm touches; supports instant palm erasing.
* **Predictive Tip Trajectory**: Real-time tip prediction reduces visual latency to near-zero for natural pen feel.
* **6 Specialized Brush Styles**:
  * **Smooth Pen (`round`)**: Clean, solid, continuous digital ink.
  * **Chalk**: Stippled, blackboard-textured chalk effect with dynamic dash intervals.
  * **Flat Brush**: Calligraphic chisel-tip angle modulation.
  * **Chinese Calligraphy**: Sinusoidal pressure and double-pass tapered ink strokes.
  * **Highlighter**: Semi-transparent, multiply-blend marker for highlighting text and diagrams without obscuring content.
  * **Laser Pointer**: Glowing, decaying particle trail for emphasizing points during lectures without leaving permanent marks.
* **Color Studio**: 18 instant vibrant palette swatches, custom hex color picker, live fill sliders for stroke size, opacity, and laser decay time.
* **Sticker & Emoji Grid**: Fast one-tap stamping of educational and reaction emojis onto the canvas.

---

### 2. 📐 Geometric Shapes & Mathematical Construction
* **2D Shapes**: Rectangles, Rounded Rectangles, Circles, Ellipses, Triangles, Right Triangles, Stars, Regular Polygons (Pentagon, Hexagon), Diamonds, Clouds, Speech Bubbles, and Hearts.
* **3D Shapes**: Interactive perspective models including Cubes, Cuboids, Spheres, Cylinders, Cones, Frustums, Pyramids, Prisms, Octahedrons, Hemispheres, and Tetrahedrons.
* **Lines & Connectors**: Solid lines, dashed lines, dotted lines, single-headed arrows, double-headed arrows, and orthogonal flowchart connectors.
* **Interactive Compass**: On-screen drawing compass for precise circle and arc geometry.

---

### 3. 🛡️ Intelligent Eraser Engine
* **Precision Freehand Stroke Splitting**: Slices and erases individual ink segments precisely where the eraser path intersects strokes.
* **Shape & Cutout Immunity**: Shapes (2D & 3D), cropped regions, cutouts, image stickers, text boxes, and lines are **strictly protected** from the eraser tool. They can never be accidentally erased by the pen eraser.
* **Non-Destructive Live Preview**: Eraser gestures punch holes strictly into freehand ink without clipping or glitching protected background objects.
* **Clear Slide**: Quick full-slide wipe button with history preservation for instant clean slate.

---

### 4. ✂️ Smart Selection, Lasso & Object Manipulation
* **Ray-Casting Point-in-Polygon Lasso**: Freehand lasso selection accurately captures objects within the drawn boundary without accidental bounding-box spillover.
* **Tap-to-Deselect**: In a multi-selection group, tap any individual item to deselect just that item while keeping the rest selected.
* **Cyan Dashed Visual Indicators**: Individual selection indicators show exactly which objects are active.
* **Floating Vertical Object Editor (`#objectEditToolbar`)**:
  * Automatically anchors beside selected elements.
  * Fill color swatch popover with custom picker.
  * Border color swatch popover.
  * Stroke width slider and object scale tools (-10% / +10%).
  * Quick Actions: Duplicate, Copy, Rotate (-15° / +15°), Layer Order (Bring to Front, Send to Back), Lock/Unlock, Group/Ungroup, and Delete.
* **Snip / Crop / Extract Region**: Draw around any area of a slide or PDF and tap **✂️ Crop / Extract Area** to convert that region into an independent, movable sticker.

---

### 5. 📄 PDF Annotation & Slide Management
* **Multi-Page PDF Importing**: Open textbooks, worksheets, and exam papers directly into the canvas.
* **Left-Hand Slide Navigator**: Collapsible slide thumbnail drawer with reordering, cloning, and slide creation.
* **Slide Grid Overlay**: Toggle ruled lines, grid paper, dot grid, or coordinate axes for neat handwriting and math demonstrations.
* **PDF Export**: Export entire annotated whiteboard sessions or individual slides as high-resolution PDF documents.

---

### 6. 🧰 Classroom Presentation Utilities
* **Stopwatch & Countdown Timer**: Draggable floating widget for timed classroom exercises and quizzes.
* **Scientific Calculator**: On-canvas calculator for math, physics, and chemistry lessons.
* **Interactive Graph Plotter**: Plot mathematical formulas and functions in real-time.
* **Student Poll Panel**: Create and conduct instant polls directly from the whiteboard.
* **Screen Magnifier**: Zoom in on intricate PDF diagrams or tiny formulas.
* **Embedded Web Browser**: In-app mini browser for looking up diagrams and web resources without leaving the presentation.
* **Rich Text Tool**: Format and place high-contrast text boxes across the board.

---

### 7. ⚡ Architecture & Performance Optimization
* **Dual-Layer Canvas Architecture**:
  * **Base Canvas (`strokesBaseCanvas`)**: Renders committed objects off-screen to avoid full redraws on every pointer tick.
  * **Live Gesture Canvas (`drawCanvas`)**: Handles high-frequency real-time pen strokes, predicted tips, and interactive selection overlays at 60fps.
* **Low-Spec Hardware Mode (`body.perf-mode`)**: Specially optimized for 2GB/4GB Android Smart TV / IFP hardware. Automatically disables heavy box-shadows, blurs, and backdrop filters for sustained smooth frame rates.
* **PWA & Offline First (`sw.js`)**: Progressive Web App installable from Chrome/Edge with offline service worker precaching.

---

## 📁 Directory Structure

```text
INFI-BOARD-main/main/
├── assets/                    # Optimized transparent branding logos & icons
│   ├── INFI-BOARD.png         # Master transparent logo
│   ├── logo-512.png           # 512px high-res splash & onboarding logo
│   ├── logo-192.png           # 192px mobile, favicon, and topbar icon
│   └── logo.png               # Web standard asset
├── css/                       # Modular stylesheets
│   ├── app.css                # Core smart-board styling & component layout
│   ├── onboarding.css         # Welcome dialog and session selector
│   ├── animations.css         # Transitions and smooth UI keyframes
│   └── performance.css        # Low-memory device optimization overrides
├── js/                        # JavaScript application engine
│   ├── app.js                 # Primary application controller & drawing engine
│   ├── annotation/            # Canvas engine & geometry submodules
│   ├── pdf/                   # PDF.js loader & page caching
│   ├── performance/           # Memory manager & DOM caching
│   ├── ui/                    # Thumbnail sidebar & UI controllers
│   └── utils/                 # Coordinate transformations & helper math
├── env.js                     # Environment & runtime configurations
├── index.html                 # Main application single-page layout
├── sw.js                      # Service Worker for offline PWA caching
└── README.md                  # Comprehensive documentation
```

---

## ⌨️ Keyboard Shortcuts

| Shortcut | Action |
| :--- | :--- |
| `Ctrl + Z` / `Cmd + Z` | Undo last stroke / action |
| `Ctrl + Y` / `Ctrl + Shift + Z` | Redo action |
| `Ctrl + C` / `Cmd + C` | Copy selected object(s) |
| `Ctrl + V` / `Cmd + V` | Paste copied object(s) |
| `Ctrl + D` | Duplicate selected object(s) |
| `Delete` / `Backspace` | Delete selected object(s) |
| `Ctrl + A` | Select all objects on the current slide |
| `P` | Switch to Pen tool |
| `E` | Switch to Eraser tool |
| `S` | Switch to Selector tool |
| `L` | Switch to Laser Pointer |
| `[` / `]` | Decrease / Increase stroke width |
| `Arrow Left` / `Page Up` | Previous slide |
| `Arrow Right` / `Page Down` | Next slide |
| `F11` | Toggle Fullscreen Mode |

---

## 🛠️ Getting Started

### Method 1: Direct Browser Launch (Zero Installation)
Because INFI-BOARD is built entirely on native web standards:
1. Clone or extract this repository.
2. Double-click `index.html` to open it in **Google Chrome**, **Microsoft Edge**, **Brave**, or any modern browser.

### Method 2: Local HTTP Server (Recommended for PWA & Service Workers)
For full Service Worker caching and PWA installation:
```bash
# Using Python 3:
python3 -m http.server 8080

# Or using Node.js http-server:
npx http-server -p 8080
```
Then navigate to `http://localhost:8080` in your browser and click **Install App** from the top prompt.

---

## 🔒 Privacy & Offline Assurance

* **100% Local Processing**: All annotations, drawings, and imported PDFs reside entirely within your local browser's memory and IndexedDB/LocalStorage.
* **No Telemetry / No Tracking**: Zero analytics trackers or third-party cookies.
* **Classroom Session Resilience**: Auto-saves session state locally so work is never lost if the browser or interactive board restarts.

---

## 📄 License

Developed by **INFI-VERSE**. All rights reserved.
