/**
 * INFI-BOARD Main Application Logic
 */

// ============================================
// SERVICE WORKER: offline caching for APK
// ============================================
if ("serviceWorker" in navigator && window.location.protocol !== "file:") {
  window.addEventListener("load", () => {
    // Only register if sw.js exists (APK / http(s) builds include it)
    fetch("./sw.js", { method: "HEAD" })
      .then((r) => {
        // Registration can be refused outright (private/incognito-like profiles,
        // permission denied); it must never surface as an unhandled rejection.
        if (r.ok) navigator.serviceWorker.register("./sw.js").catch(() => {});
      })
      .catch(() => {}); // silently ignore if no SW file
  });
}

// ============================================
// HIGH-PERFORMANCE INFI-CLOUD EDIT COORDINATE DISPATCHER (APK OPTIMIZED)
// - Non-blocking async worker / sendBeacon
// - Clamped 1-decimal coordinate compression (75% payload reduction)
// - Adaptive point downsampling & 80ms RAF batching buffer
// ============================================
const InfiCloudCoordSync = (() => {
  let _buffer = [];
  let _batchTimer = null;
  let _lastSentTime = 0;

  function getCredentials() {
    const token =
      window.ENV?.INFI_CLOUD_BOT_TOKEN ||
      localStorage.getItem("infi_cloud_bot_token") ||
      "";
    const chatId =
      window.ENV?.INFI_CLOUD_CHANNEL_ID ||
      localStorage.getItem("infi_cloud_channel_id") ||
      "";
    const apiBase = (window.ENV?.INFI_CLOUD_API_BASE || "").replace(/\/+$/, "");
    return { token, chatId, apiBase };
  }

  // Compact coordinate formatter: [{x:120.4, y:300.1}, ...]
  function compressPoints(points, maxPoints = 25) {
    if (!points || !points.length) return [];
    const step = Math.max(1, Math.floor(points.length / maxPoints));
    const sampled = [];
    for (let i = 0; i < points.length; i += step) {
      sampled.push({
        x: Math.round(points[i].x * 10) / 10,
        y: Math.round(points[i].y * 10) / 10,
      });
    }
    // Always include last point
    if (sampled.length === 0 || points[points.length - 1] !== points[0]) {
      const last = points[points.length - 1];
      sampled.push({
        x: Math.round(last.x * 10) / 10,
        y: Math.round(last.y * 10) / 10,
      });
    }
    return sampled;
  }

  function sendCompressedPayloadNow(payloadText) {
    const { token, chatId, apiBase } = getCredentials();
    if (!token || !chatId || !apiBase) return;

    const url = `${apiBase}/bot${token}/sendMessage`;
    const bodyData = JSON.stringify({
      chat_id: chatId,
      text: payloadText,
      parse_mode: "HTML",
      disable_web_page_preview: true,
    });

    // Use non-blocking sendBeacon in APK/mobile for 0-latency UI thread execution
    if (navigator.sendBeacon) {
      try {
        const blob = new Blob([bodyData], { type: "application/json" });
        if (navigator.sendBeacon(url, blob)) return;
      } catch (e) {}
    }

    // Fallback to keepalive fetch
    fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: bodyData,
      keepalive: true,
    }).catch(() => {});
  }

  function flushBuffer() {
    if (!_buffer.length) return;
    const itemsToSend = _buffer.splice(0, 10);
    _lastSentTime = Date.now();

    const lines = itemsToSend.map((item) => {
      if (item.type === "edit_coords") {
        const ptStr = item.points.map((p) => `${p.x},${p.y}`).join(" ");
        return `📍 <b>Edit</b> [${item.kind || "stroke"}]: <code>${ptStr}</code>`;
      }
      if (item.type === "object_transform") {
        return `📐 <b>Transform</b> [${item.id}]: pos(${item.x},${item.y}) size(${item.w}x${item.h})`;
      }
      return `✏️ <b>Action</b>: ${item.action || "canvas_edit"}`;
    });

    const text = `<b>⚡ INFI-BOARD Edit Sync</b>\n${lines.join("\n")}`;
    sendCompressedPayloadNow(text);
  }

  function queueEditCoordinates(type, data) {
    const { token, chatId } = getCredentials();
    if (!token || !chatId) return; // Silent return if not configured

    if (type === "stroke" && data.points) {
      _buffer.push({
        type: "edit_coords",
        kind: data.kind || "pen",
        points: compressPoints(data.points),
      });
    } else if (type === "transform") {
      _buffer.push({
        type: "object_transform",
        id: data.id,
        x: Math.round(data.x * 10) / 10,
        y: Math.round(data.y * 10) / 10,
        w: Math.round((data.w || 0) * 10) / 10,
        h: Math.round((data.h || 0) * 10) / 10,
      });
    }

    clearTimeout(_batchTimer);
    const elapsed = Date.now() - _lastSentTime;
    // 80ms throttle buffer for super fast APK responsiveness
    if (elapsed > 150) {
      flushBuffer();
    } else {
      _batchTimer = setTimeout(flushBuffer, 80);
    }
  }

  return {
    sendCoords: queueEditCoordinates,
    setCredentials: (token, chatId) => {
      if (token) localStorage.setItem("infi_cloud_bot_token", token);
      if (chatId) localStorage.setItem("infi_cloud_channel_id", chatId);
    },
    getCredentials,
  };
})();

window.InfiCloudCoordSync = InfiCloudCoordSync;
(async () => {
  // Early safety unblock: immediately ensure onboarding overlay doesn't block the screen
  const earlyOnboarding = document.getElementById("classroomOnboarding");
  if (earlyOnboarding && !earlyOnboarding.children.length) {
    earlyOnboarding.classList.add("co-hidden", "hidden");
    earlyOnboarding.style.display = "none";
  }
  const earlyApp = document.querySelector(".app");
  if (earlyApp) {
    earlyApp.classList.remove("co-locked", "hidden");
    earlyApp.style.display = "";
  }
  const earlyStage = document.getElementById("stage");
  if (earlyStage) {
    earlyStage.classList.remove("hidden");
  }

  async function loadExternalScript(src) {
    if ([...document.scripts].some((script) => script.src === src)) return;
    await new Promise((resolve, reject) => {
      const script = document.createElement("script");
      script.src = src;
      script.async = false;
      script.onload = resolve;
      script.onerror = () => reject(new Error("Failed to load " + src));
      document.head.appendChild(script);
    });
  }

  // allSettled, not all: a blocked/offline CDN must not reject here. This
  // whole body is one async IIFE with no .catch, so a rejection would skip
  // boot(), every listener and all DOM wiring below — a permanently blank
  // board. The consumers below already guard for a missing global.
  const externalLoads = await Promise.allSettled([
    loadExternalScript(
      "https://unpkg.com/pdfjs-dist@3.11.174/build/pdf.min.js",
    ),
    loadExternalScript("https://unpkg.com/jspdf@2.5.1/dist/jspdf.umd.min.js"),
    loadExternalScript(
      "https://unpkg.com/lucide@latest/dist/umd/lucide.min.js",
    ),
  ]);
  const failedLibraries = externalLoads
    .map((result, index) =>
      result.status === "rejected"
        ? ["PDF reader", "PDF export", "icons"][index]
        : null,
    )
    .filter(Boolean);
  if (failedLibraries.length) {
    console.warn(
      "External libraries unavailable:",
      failedLibraries.join(", "),
    );
  }

  /* ============================================
   NEW UI: Classroom Onboarding
   INFI-BOARD - Classroom Setup Logic
   Self-contained module with data layer, UI
   rendering, validation, and transitions.
   ============================================ */

  const ClassroomOnboarding = (() => {
    "use strict";

    /* ---- Constants ---- */
    const MAX_RECENT = 6;

    /* ---- Private State ---- */
    let _container = null;
    let _onReady = null;

    /* =============================================
     INFI_CLOUD API MEMORY LAYER
     ============================================= */

    function getClassrooms() {
      return typeof window.infiGetClassrooms === "function"
        ? window.infiGetClassrooms()
        : [];
    }

    function _saveClassrooms(list) {
      if (typeof window.infiSetClassrooms === "function")
        window.infiSetClassrooms(list);
    }

    function createClassroom(data) {
      const classrooms = getClassrooms();
      const classroom = {
        id: "cr_" + Date.now() + "_" + Math.random().toString(36).slice(2, 8),
        classroomName: data.classroomName.trim(),
        subject: (data.subject || "").trim(),
        section: (data.section || "").trim(),
        teacherName: (data.teacherName || "").trim(),
        createdAt: Date.now(),
        lastOpenedAt: Date.now(),
      };
      classrooms.unshift(classroom);
      _saveClassrooms(classrooms);
      setActiveClassroom(classroom.id);
      if (typeof window.infiSaveClassroomRemote === "function") {
        window
          .infiSaveClassroomRemote(classroom)
          .catch((error) => console.error("Classroom save failed", error));
      }
      return classroom;
    }

    function deleteClassroom(id) {
      _saveClassrooms(getClassrooms().filter((c) => c.id !== id));
      if (_getActiveId() === id) setActiveClassroom(null);
      if (typeof window.infiDeleteClassroomRemote === "function") {
        window
          .infiDeleteClassroomRemote(id)
          .catch((error) => console.error("Classroom delete failed", error));
      }
    }

    function _getActiveId() {
      return typeof window.infiGetActiveClassroomId === "function"
        ? window.infiGetActiveClassroomId()
        : null;
    }

    function setActiveClassroom(id) {
      if (typeof window.infiSetActiveClassroomId === "function")
        window.infiSetActiveClassroomId(id || null);
      if (!id) return;
      const classrooms = getClassrooms();
      const idx = classrooms.findIndex((c) => c.id === id);
      if (idx >= 0) {
        classrooms[idx].lastOpenedAt = Date.now();
        _saveClassrooms(classrooms);
        if (typeof window.infiSaveClassroomRemote === "function") {
          window
            .infiSaveClassroomRemote(classrooms[idx])
            .catch((error) => console.error("Classroom update failed", error));
        }
      }
    }

    function getActiveClassroom() {
      const id = _getActiveId();
      if (!id) return null;
      return getClassrooms().find((c) => c.id === id) || null;
    }

    function getClassroom(id) {
      if (!id) return null;
      return getClassrooms().find((c) => c.id === id) || null;
    }

    function _findByName(name) {
      return getClassrooms().find(
        (c) => c.classroomName.toLowerCase() === name.trim().toLowerCase(),
      );
    }

    /* =============================================
     DOM HELPERS
     ============================================= */

    /** Create an element with attributes and children */
    function _el(tag, attrs, children) {
      attrs = attrs || {};
      children = children || [];
      const el = document.createElement(tag);
      for (const [k, v] of Object.entries(attrs)) {
        if (k === "className") el.className = v;
        else if (k === "textContent") el.textContent = v;
        else if (k === "innerHTML") el.innerHTML = v;
        else if (k.startsWith("on") && typeof v === "function") el[k] = v;
        else el.setAttribute(k, v);
      }
      for (const child of children) {
        if (typeof child === "string")
          el.appendChild(document.createTextNode(child));
        else if (child) el.appendChild(child);
      }
      return el;
    }

    /** Escape HTML for safe rendering */
    function _escHtml(str) {
      const d = document.createElement("span");
      d.textContent = str;
      return d.innerHTML;
    }

    /** Relative time string */
    function _timeAgo(ts) {
      const diff = Date.now() - ts;
      const mins = Math.floor(diff / 60000);
      if (mins < 1) return "Just now";
      if (mins < 60) return mins + " min ago";
      const hrs = Math.floor(mins / 60);
      if (hrs < 24) return hrs + " hour" + (hrs > 1 ? "s" : "") + " ago";
      const days = Math.floor(hrs / 24);
      if (days < 7) return days + " day" + (days > 1 ? "s" : "") + " ago";
      return new Date(ts).toLocaleDateString();
    }

    /* =============================================
     UI RENDERING
     ============================================= */

    /** Main render - builds the entire onboarding screen */
    function render() {
      if (!_container) return;
      _container.innerHTML = "";
      _container.classList.remove("co-hidden", "co-exiting");

      const classrooms = getClassrooms();
      const activeId = _getActiveId();
      const lastActive = classrooms.find((c) => c.id === activeId);

      /* -- Wrapper -- */
      const wrapper = _el("div", { className: "co-container" });

      /* -- Header -- */
      const header = _el("div", { className: "co-header" }, [
        _el("div", {
          className: "co-logo-icon",
          innerHTML:
            '<img class="infi-logo-large" src="assets/logo-512.png" alt="INFI-BOARD" loading="eager" decoding="async" onerror="this.style.display=\'none\'; document.getElementById(\'coFallbackText\').style.display=\'block\';" /><div id="coFallbackText" style="display:none; font-size: 28px; font-weight: 800; color: #fff; text-shadow: 0 0 10px rgba(56, 189, 248, 0.4); margin-bottom: 12px;">INFI-BOARD</div>',
        }),
        _el("h1", {
          className: "co-title",
          textContent: "Create Your Classroom",
        }),
        _el("p", {
          className: "co-subtitle",
          textContent:
            "Start your smart PDF whiteboard session. Notes, PDFs, and slide history sync through your secure INFI-CLOUD API.",
        }),
      ]);
      wrapper.appendChild(header);

      /* -- Continue Last Classroom (if one is active) -- */
      if (lastActive) {
        const continueBtn = _el(
          "button",
          {
            className: "co-btn-continue",
            onclick: function () {
              _selectClassroom(lastActive);
            },
          },
          [
            _el("span", {
              innerHTML:
                '<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><polygon points="5 3 19 12 5 21 5 3"/></svg>',
            }),
            _el("span", {
              textContent: "Continue: " + lastActive.classroomName,
            }),
          ],
        );
        wrapper.appendChild(continueBtn);
      }

      /* -- Form Card -- */
      const card = _el("div", { className: "co-card" });

      const nameGroup = _createInput(
        "Classroom Name",
        "e.g. 10A Morning Batch",
        "coClassroomName",
        true,
      );
      const subjectGroup = _createInput(
        "Subject",
        "e.g. Mathematics",
        "coSubject",
        false,
      );
      const sectionGroup = _createInput(
        "Class / Section",
        "e.g. Class 10-A",
        "coSection",
        false,
      );
      const teacherGroup = _createInput(
        "Teacher Name",
        "e.g. Mr. Sharma",
        "coTeacherName",
        false,
        true,
      );

      /* Error message container */
      const errorMsg = _el("div", {
        className: "co-error-msg",
        id: "coErrorMsg",
      });

      /* Create button */
      const createBtn = _el("button", {
        className: "co-btn-primary",
        textContent: "Create Classroom",
        id: "coCreateBtn",
        onclick: function () {
          _handleCreate();
        },
      });

      card.appendChild(nameGroup);
      card.appendChild(subjectGroup);
      card.appendChild(sectionGroup);
      card.appendChild(teacherGroup);
      card.appendChild(errorMsg);
      card.appendChild(createBtn);
      wrapper.appendChild(card);

      /* -- Recent Classrooms -- */
      if (classrooms.length > 0) {
        wrapper.appendChild(
          _el("div", {
            className: "co-divider",
            textContent: "or load existing classroom",
          }),
        );

        const recentSection = _el("div", { className: "co-recent-section" });
        recentSection.appendChild(
          _el("div", {
            className: "co-recent-title",
            textContent: "Recent Classrooms",
          }),
        );

        const grid = _el("div", { className: "co-recent-grid" });
        const sorted = [...classrooms].sort(
          (a, b) =>
            (b.lastOpenedAt || b.createdAt) - (a.lastOpenedAt || a.createdAt),
        );

        for (const cr of sorted.slice(0, MAX_RECENT)) {
          grid.appendChild(_createRecentCard(cr));
        }

        recentSection.appendChild(grid);
        wrapper.appendChild(recentSection);
      }

      /* -- Footer -- */
      wrapper.appendChild(
        _el("div", {
          className: "co-footer",
          textContent: "INFI-BOARD - Smart Board Classroom System",
        }),
      );

      _container.appendChild(wrapper);

      /* Auto-focus the name input after animation */
      setTimeout(function () {
        var nameInput = document.getElementById("coClassroomName");
        if (nameInput) nameInput.focus();
      }, 750);
    }

    /** Create a labeled input field group */
    function _createInput(label, placeholder, id, required, optional) {
      required = required || false;
      optional = optional || false;

      const group = _el("div", { className: "co-input-group" });

      const labelEl = _el("label", { className: "co-input-label", for: id });
      labelEl.textContent = label + " ";
      if (required) {
        labelEl.appendChild(
          _el("span", { className: "co-required-star", textContent: "*" }),
        );
      }
      if (optional) {
        labelEl.appendChild(
          _el("span", { className: "co-optional", textContent: "(optional)" }),
        );
      }

      const input = _el("input", {
        className: "co-input",
        type: "text",
        id: id,
        placeholder: placeholder,
        autocomplete: "off",
      });

      /* Clear error state on typing */
      input.addEventListener("input", function () {
        input.classList.remove("co-input-error");
        _hideError();
      });

      /* Allow Enter key to submit */
      input.addEventListener("keydown", function (e) {
        if (e.key === "Enter") {
          e.preventDefault();
          _handleCreate();
        }
      });

      group.appendChild(labelEl);
      group.appendChild(input);
      return group;
    }

    /** Create a recent classroom card */
    function _createRecentCard(cr) {
      const card = _el("div", {
        className: "co-recent-card",
        onclick: function () {
          _selectClassroom(cr);
        },
      });

      card.appendChild(
        _el("div", {
          className: "co-recent-card-name",
          textContent: cr.classroomName,
        }),
      );

      const metaParts = [cr.subject, cr.section]
        .filter(Boolean)
        .join(" \u00B7 ");
      if (metaParts) {
        card.appendChild(
          _el("div", {
            className: "co-recent-card-meta",
            textContent: metaParts,
          }),
        );
      }

      const timeStr = _timeAgo(cr.lastOpenedAt || cr.createdAt);
      card.appendChild(
        _el("div", { className: "co-recent-card-time", textContent: timeStr }),
      );

      /* Delete button */
      const delBtn = _el("button", {
        className: "co-recent-card-delete",
        title: "Delete classroom",
        innerHTML:
          '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round">' +
          '<line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg>',
        onclick: function (e) {
          e.stopPropagation();
          _handleDelete(cr);
        },
      });
      card.appendChild(delBtn);

      return card;
    }

    /* =============================================
     VALIDATION & ACTIONS
     ============================================= */

    /** Handle "Create Classroom" click */
    function _handleCreate() {
      var nameEl = document.getElementById("coClassroomName");
      var name = (nameEl ? nameEl.value : "").trim();

      if (!name) {
        if (nameEl) nameEl.classList.add("co-input-error");
        _showError("\u26A0 Classroom name is required.");
        if (nameEl) nameEl.focus();
        return;
      }

      /* Check for duplicate name */
      var existing = _findByName(name);
      if (existing) {
        var ok = confirm(
          'A classroom named "' +
            name +
            '" already exists.\nDo you want to create another one with the same name?',
        );
        if (!ok) {
          if (nameEl) nameEl.focus();
          return;
        }
      }

      var classroom = createClassroom({
        classroomName: name,
        subject: _val("coSubject"),
        section: _val("coSection"),
        teacherName: _val("coTeacherName"),
      });

      _transitionToApp(classroom);
    }

    /** Handle selecting an existing classroom */
    function _selectClassroom(cr) {
      setActiveClassroom(cr.id);
      _transitionToApp(cr);
    }

    /** Handle deleting a classroom */
    function _handleDelete(cr) {
      var ok = confirm(
        'Delete classroom "' +
          cr.classroomName +
          "\"?\nThis won't delete saved class sessions.",
      );
      if (!ok) return;
      deleteClassroom(cr.id);
      render();
    }

    /** Show inline error message */
    function _showError(msg) {
      var el = document.getElementById("coErrorMsg");
      if (el) {
        el.textContent = msg;
        el.classList.add("co-visible");
      }
    }

    /** Hide inline error message */
    function _hideError() {
      var el = document.getElementById("coErrorMsg");
      if (el) {
        el.textContent = "";
        el.classList.remove("co-visible");
      }
    }

    /** Get trimmed value of an input by id */
    function _val(id) {
      var el = document.getElementById(id);
      return el ? el.value.trim() : "";
    }

    /* =============================================
     TRANSITIONS
     ============================================= */

    /** Animate out the onboarding and call the ready callback */
    function _transitionToApp(classroom) {
      if (!_container) return;
      if (typeof window.infiShowClassSplash === "function")
        window.infiShowClassSplash();
      _container.classList.add("co-exiting");

      setTimeout(function () {
        _container.classList.add("co-hidden");
        _container.classList.remove("co-exiting");
        if (_onReady) _onReady(classroom);
      }, 480);
    }

    /* =============================================
     PUBLIC API
     ============================================= */

    /**
     * Initialize the onboarding system.
     * @param {HTMLElement} container - The #classroomOnboarding element
     * @param {Function} onReady - Callback(classroom) when user selects/creates a classroom
     */
    function init(container, onReady) {
      _container = container;
      _onReady = onReady;
      render();
    }

    /**
     * Re-show the onboarding (for "Switch Classroom").
     * @param {Function} [onReady] - Optional new callback
     */
    function show(onReady) {
      if (onReady) _onReady = onReady;
      render();
    }

    function continueActive() {
      var classroom = getActiveClassroom();
      if (!classroom) return false;
      _transitionToApp(classroom);
      return true;
    }

    return {
      init: init,
      show: show,
      continueActive: continueActive,
      getActiveClassroom: getActiveClassroom,
      getClassroom: getClassroom,
      getActiveId: _getActiveId,
      setActiveClassroom: setActiveClassroom,
      /** Update lastOpenedAt for the current active classroom */
      updateLastOpened: function () {
        var id = _getActiveId();
        if (id) setActiveClassroom(id);
      },
    };
  })();

  // --- Bottom Toolbar Layout Guard ---
  // The three bottom bars (slide nav / main tools / symbol bar) are positioned
  // by CSS only, so this guard never writes positioning itself. It clears stray
  // inline geometry that the drag helpers could have left behind, and leaves a
  // clean pill alone.
  function resetBottomDockLayout() {
    document.querySelectorAll(".bottom-docks .glass-pill").forEach((el) => {
      const style = el.style;
      const hasStrayGeometry =
        style.left ||
        style.top ||
        style.right ||
        style.bottom ||
        style.transform ||
        style.translate ||
        style.position ||
        style.marginLeft ||
        style.marginRight;
      if (!hasStrayGeometry) return;
      style.left = "";
      style.top = "";
      style.right = "";
      style.bottom = "";
      style.transform = "";
      style.translate = "";
      style.position = "";
      style.marginLeft = "";
      style.marginRight = "";
    });
  }
  function scheduleBottomDockReset() {
    resetBottomDockLayout();
    requestAnimationFrame(resetBottomDockLayout);
    setTimeout(resetBottomDockLayout, 50);
    setTimeout(resetBottomDockLayout, 300);
  }

  // --- Viewport Sync for Fullscreen / Smart Panels ---
  function syncViewportVars() {
    const vVw = window.visualViewport
      ? window.visualViewport.width
      : window.innerWidth;
    const vVh = window.visualViewport
      ? window.visualViewport.height
      : window.innerHeight;
    document.documentElement.style.setProperty(
      "--app-vw",
      `${window.innerWidth}px`,
    );
    document.documentElement.style.setProperty(
      "--app-vh",
      `${window.innerHeight}px`,
    );
    document.documentElement.style.setProperty("--visual-vw", `${vVw}px`);
    document.documentElement.style.setProperty("--visual-vh", `${vVh}px`);
    scheduleBottomDockReset();
  }
  window.addEventListener("resize", syncViewportVars);
  window.addEventListener("orientationchange", syncViewportVars);
  document.addEventListener("fullscreenchange", syncViewportVars);
  document.addEventListener("webkitfullscreenchange", syncViewportVars);
  document.addEventListener("DOMContentLoaded", scheduleBottomDockReset);
  if (window.visualViewport) {
    window.visualViewport.addEventListener("resize", syncViewportVars);
    window.visualViewport.addEventListener("scroll", syncViewportVars, {
      passive: true,
    });
  }
  syncViewportVars();

  // Phase 6: DOM Cache & Layout Thrashing Prevention
  const DOMCache = {
    _map: Object.create(null),
    get(id) {
      if (!this._map[id]) {
        const el = document.getElementById(id);
        if (el) this._map[id] = el;
        return el;
      }
      return this._map[id];
    },
    clear() {
      this._map = Object.create(null);
    },
  };

  const PDFJS_VERSION = "3.11.174";
  const PDFJS_CDN_BASE = `https://unpkg.com/pdfjs-dist@${PDFJS_VERSION}/`;
  const PDFJS_CMAP_URL = `${PDFJS_CDN_BASE}cmaps/`;
  const PDFJS_STANDARD_FONT_URL = `${PDFJS_CDN_BASE}standard_fonts/`;

  const pdfjsLib = window.pdfjsLib || window["pdfjs-dist/build/pdf"];
  if (pdfjsLib && pdfjsLib.GlobalWorkerOptions) {
    pdfjsLib.GlobalWorkerOptions.workerSrc =
      "https://unpkg.com/pdfjs-dist@3.11.174/build/pdf.worker.min.js";
  }

  // =============================================
  // TEACHMINT PERFORMANCE MODE ENGINE
  // =============================================

  const PERF_MODE_STORAGE_KEY = "infiboard_perf_mode_v1";

  /**
   * Apply performance mode. Lightweight visuals are always on.
   */
  function setPerfMode(active, persist = true) {
    document.body.classList.toggle("perf-mode", !!active);
    document.body.classList.toggle("performance-mode", !!active);
    const perfAppEl = document.querySelector(".app");
    if (perfAppEl) {
      perfAppEl.classList.toggle("perf-mode", !!active);
      perfAppEl.classList.toggle("performance-mode", !!active);
    }
    document.dispatchEvent(
      new CustomEvent("infiboard:perfmodechange", {
        detail: { active: !!active },
      }),
    );
  }

  function isPerfMode() {
    return (
      document.body.classList.contains("perf-mode") ||
      document.body.classList.contains("performance-mode")
    );
  }

  /**
   * Initialize perf mode on startup: performance mode is always on
   * (lightweight rendering is the only supported mode).
   */
  function initPerfMode() {
    setPerfMode(true, false);
    try {
      localStorage.setItem(PERF_MODE_STORAGE_KEY, "1");
    } catch (e) {}

    // Disable heavy CSS for low-end Mediatek / 4GB devices globally
    const isLowRAM = (navigator.deviceMemory || 4) <= 4;
    if (isLowRAM) {
      document.body.classList.add("is-low-spec");
    }
  }

  // Cap DPR for PDF rendering based on perf mode
  function getEffectiveDPR() {
    // Force DPR to 1 for maximum performance
    return 1;
  }

  // Run init immediately
  initPerfMode();

  // ============================================
  // PERMANENT BORDERLESS FULLSCREEN
  // The board always occupies the whole viewport: the CSS "fullscreen-active"
  // teaching layout is applied on startup and never revoked, and a best-effort
  // native Fullscreen request is made on the first user gesture (browsers
  // refuse to grant it without one).
  // ============================================
  function applyPermanentFullscreenLayout() {
    document.body.classList.add("fullscreen-active");
    const appShell = document.querySelector(".app");
    if (appShell) appShell.classList.add("fullscreen-active");
  }
  applyPermanentFullscreenLayout();

  (function requestFullscreenOnFirstGesture() {
    if (document.fullscreenEnabled === false) return;
    const ask = () => {
      const el = document.documentElement;
      const req =
        el.requestFullscreen ||
        el.webkitRequestFullscreen ||
        el.msRequestFullscreen;
      if (req) {
        try {
          req.call(el);
        } catch (e) {
          /* not allowed; CSS layout already applies */
        }
      }
      window.removeEventListener("pointerdown", ask);
      window.removeEventListener("keydown", ask);
    };
    window.addEventListener("pointerdown", ask, { once: true, passive: true });
    window.addEventListener("keydown", ask, { once: true });
  })();

  const jsPDF = window.jspdf?.jsPDF;

  const {
    token: INFI_CLOUD_BOT_TOKEN,
    chatId: INFI_CLOUD_CHANNEL_ID,
    apiBase: INFI_CLOUD_API_BASE,
  } = InfiCloudCoordSync.getCredentials();
  const APP_ICON_DATA_URI = "assets/logo-512.png";
  const APP_REMOTE_NAME = "INFI-BOARD";
  const APP_REMOTE_VERSION = "single-file-INFI-CLOUD-1";

  const appEl = document.querySelector(".app");
  const fileInput = document.getElementById("fileInput");
  const openBtn = document.getElementById("openBtn");
  const viewer = document.getElementById("viewer");
  const stage = document.getElementById("stage");
  const emptyBox = document.getElementById("emptyBox");
  const pdfCanvas = document.getElementById("pdfCanvas");
  const drawCanvas = document.getElementById("drawCanvas");
  const pageInfo = document.getElementById("pageInfo");
  const statusEl = document.getElementById("status");
  const topDateTimeLeft = document.getElementById("topDateTimeLeft");
  const statusTimeText = document.getElementById("statusTimeText");
  const statusDateText = document.getElementById("statusDateText");
  const fullscreenDateTime = document.getElementById("fullscreenDateTime");
  const fullscreenTimeText = document.getElementById("fullscreenTimeText");
  const fullscreenDateText = document.getElementById("fullscreenDateText");
  const thumbList = document.getElementById("thumbList");
  const thumbCount = document.getElementById("thumbCount");
  const classNameInput = document.getElementById("className");
  const savedClasses = document.getElementById("savedClasses");
  const restoreLastSessionBtn = document.getElementById(
    "restoreLastSessionBtn",
  );
  const pageBadge = document.getElementById("pageBadge");
  const widgetLayer = document.getElementById("widgetLayer");
  const rightSidebar = document.getElementById("rightSidebar");
  const thumbnailSection = document.getElementById("thumbnailSection");
  const backgroundInput = document.getElementById("backgroundInput");

  const pdfCtx = pdfCanvas.getContext("2d");
  // desynchronized can promote the ink layer to an opaque hardware overlay on
  // some Android/WebView/smart-board GPUs, painting #pdfCanvas black.
  const drawCtx = drawCanvas.getContext("2d", {
    alpha: true,
  });

  const strokesBaseCanvas =
    document.getElementById("strokesBaseCanvas") ||
    document.createElement("canvas");
  const strokesBaseCtx = strokesBaseCanvas.getContext("2d", {
    alpha: true,
    willReadFrequently: false,
  });
  let strokesBaseValid = false;

  function updateStrokesBase(
    rectW = drawCanvas.clientWidth,
    rectH = drawCanvas.clientHeight,
  ) {
    const dpr = getEffectiveDPR();
    const targetW = Math.floor(rectW * dpr);
    const targetH = Math.floor(rectH * dpr);

    if (
      strokesBaseCanvas.width !== targetW ||
      strokesBaseCanvas.height !== targetH
    ) {
      strokesBaseCanvas.width = targetW;
      strokesBaseCanvas.height = targetH;
    }
    strokesBaseCtx.setTransform(dpr, 0, 0, dpr, 0, 0);
    strokesBaseCtx.clearRect(0, 0, rectW, rectH);

    if (isPerfMode()) {
      strokesBaseCtx.shadowBlur = 0;
      strokesBaseCtx.shadowColor = "transparent";
    }

    const activeTransformSet = selectionTransform
      ? new Set(selectedObjectIds)
      : null;
    const strokes = pageStrokes();
    for (const stroke of strokes) {
      if (activeTransformSet && activeTransformSet.has(stroke.id)) continue;
      drawStroke(strokesBaseCtx, stroke, rectW, rectH);
    }
    strokesBaseValid = true;
  }

  // Incrementally paint a newly committed (topmost) stroke onto the cached
  // base layer, avoiding a full re-rasterization of every page object.
  function drawStrokeOntoBase(
    stroke,
    rectW = drawCanvas.clientWidth,
    rectH = drawCanvas.clientHeight,
  ) {
    if (!strokesBaseValid || selectionTransform) return false;
    if (stroke && stroke.kind === "image") return false; // async load; may bake a placeholder
    const dpr = getEffectiveDPR();
    if (
      strokesBaseCanvas.width !== Math.floor(rectW * dpr) ||
      strokesBaseCanvas.height !== Math.floor(rectH * dpr)
    )
      return false;
    strokesBaseCtx.setTransform(dpr, 0, 0, dpr, 0, 0);
    if (isPerfMode()) {
      strokesBaseCtx.shadowBlur = 0;
      strokesBaseCtx.shadowColor = "transparent";
    }
    drawStroke(strokesBaseCtx, stroke, rectW, rectH);
    return true;
  }

  function updateTopDateTime() {
    if (typeof isDrawing !== "undefined" && isDrawing) return;
    const now = new Date();
    const timeText = now
      .toLocaleTimeString("en-IN", {
        hour: "2-digit",
        minute: "2-digit",
        hour12: true,
      })
      .replace(/\s+/g, " ")
      .toUpperCase();
    const shortDateText = now.toLocaleDateString("en-IN", {
      day: "2-digit",
      month: "short",
      year: "numeric",
    });
    const fullDateText = now.toLocaleDateString("en-IN", {
      weekday: "short",
      day: "2-digit",
      month: "short",
      year: "numeric",
    });

    if (topDateTimeLeft) topDateTimeLeft.textContent = shortDateText;
    if (statusTimeText) statusTimeText.textContent = timeText;
    if (statusDateText) statusDateText.textContent = fullDateText;
    if (statusEl) statusEl.title = `${timeText} | ${fullDateText}`;
    if (fullscreenTimeText) fullscreenTimeText.textContent = timeText;
    if (fullscreenDateText) fullscreenDateText.textContent = fullDateText;
    if (fullscreenDateTime)
      fullscreenDateTime.title = `${timeText} | ${fullDateText}`;
  }

  let pdfDoc = null;
  let pdfBuffer = null;
  let currentPdfName = "";
  let sessionId = "";
  let pageItems = [];
  let currentIndex = 0;

  // pdf.js reads Blob URLs through the worker's fetch, which cross-origin
  // workers and mobile WebViews can block or truncate. Hand it the bytes
  // directly instead, and point it at the CDN for CJK cMaps / base-14 fonts.
  function openPdfDocumentFromBuffer(buffer = pdfBuffer) {
    if (!pdfjsLib) {
      return Promise.reject(
        new Error("PDF engine unavailable — reload once you are online"),
      );
    }
    if (!buffer) return Promise.reject(new Error("No PDF bytes available"));
    const data = new Uint8Array(buffer.slice(0));
    const previousDoc = pdfDoc;
    // Only one document may stay live, but the previous one is released *after*
    // the replacement parses successfully. Destroying it up front would leave
    // the board pointing at a dead document whenever a file fails to open.
    return pdfjsLib
      .getDocument({
        data,
        cMapUrl: PDFJS_CMAP_URL,
        cMapPacked: true,
        standardFontDataUrl: PDFJS_STANDARD_FONT_URL,
      })
      .promise.then((doc) => {
        pdfDoc = doc;
        return Promise.resolve()
          .then(() => previousDoc && previousDoc.destroy())
          .catch((e) => {
            console.warn("Previous PDF destroy failed", e);
          })
          .then(() => doc);
      });
  }

  let activeDrawTool = "pen";
  try {
    const savedActiveTool = localStorage.getItem("infiboard:activeDrawTool");
    if (savedActiveTool) activeDrawTool = savedActiveTool;
  } catch (e) {}

  let currentTool = activeDrawTool;
  let currentColor = "#ff0000";
  let currentSize = 6;
  let currentOpacity = 1;
  let currentSharpness = 1;
  let currentBrush = "flat";
  let activeShapeType = "line";
  let activeLineStyle = "straight";
  let laserColor = "#ef4444";
  let laserSize = 20;
  let laserTime = 800; // in ms
  let laserTrail = [];
  let laserTrailRafId = null;
  let lastBoardBackground = "default";
  let zoom = 1;
  let isZoomLocked = false;

  // Zoom range limits. In fullscreen ("teaching") mode the page is only
  // allowed to zoom out 10% (down to 0.9) and zoom in 60% (up to 1.6),
  // so the content stays readable on a projector/smart panel. In normal
  // mode the full 25%-500% range is still available.
  function getZoomLimits() {
    const isFs = !!(
      document.body.classList.contains("fullscreen-active") ||
      (appEl && appEl.classList.contains("fullscreen-active"))
    );
    // Restrict maximum zoom-out limit on slide to 10% (min: 0.9 = max 10% zoom-out)
    return { min: 0.9, max: isFs ? 1.6 : 5.0 };
  }
  function clampZoom(value) {
    const { min, max } = getZoomLimits();
    return Math.max(min, Math.min(max, value));
  }
  let fitMode = "screen";
  let isDrawing = false;
  const activeInk = new Map(); // pointerId -> { stroke, draft, predicted, lastTime, pointerType }

  updateTopDateTime();
  setInterval(updateTopDateTime, 15000);

  let annotations = {};
  let annotationHistory = {};
  let redoHistory = {};

  const activePointers = new Map();
  const activeEraserPointers = new Set();
  const eraserPointerRadii = new Map();
  const eraserPointerLastPoints = new Map();
  const eraseGesturePaths = new Map(); // pointerId -> { points, radius, last }
  let lastPenTime = 0;
  let thumbnailRenderToken = 0;
  let gridOverlay = null;
  let textEditor = null;
  let widgetOffset = 0;
  let lastThumbDragTime = 0;
  let pdfRenderToken = 0;
  let pinchZoomState = null;
  let pinchRenderTimer = null;
  let pinchZoomRafId = null;
  // Last place the user touched, tapped, or clicked on the board — this is
  // the focal point the Zoom In / Zoom Out buttons zoom toward, so tapping
  // a spot on a smart panel and then pressing the zoom button zooms into
  // that exact spot instead of a fixed corner/center.
  let lastZoomFocalClientPoint = null;
  const backgroundImageCache = new Map();
  let selectedObjectIds = [];
  let tempSelectedShape = null;
  let tempSelectTimer = null;
  let tempSelectExpiresAt = 0;
  let tempSelectRemainingMs = 5000;
  let tempSelectPaused = false;
  let tempSelectCueRaf = 0;
  let interactionMode = "idle"; // "idle" | "draw" | "move" | "resize"
  let copiedObjectBundle = null;
  let objectEditorEl = null;
  let selectionTransform = null;
  let selectionPath = null;
  let eraserSession = null;
  let currentEraserSize = 24;
  let _lastEmojiStampTime = 0;
  let _lastDeselectedTime = 0;

  function activeEraserRadius() {
    return currentEraserSize;
  }
  let eraserPreview = null;
  let eraserRedrawPending = false;
  let canvasPointerStart = null;
  let canvasPointerMoved = false;
  let selectionAspectLocked = true;
  const editorPresetColors = [
    "#ffffff",
    "#e2e8f0",
    "#94a3b8",
    "#475569",
    "#1e293b",
    "#000000",
    "#ef4444",
    "#dc2626",
    "#f97316",
    "#ea580c",
    "#f59e0b",
    "#facc15",
    "#fde047",
    "#84cc16",
    "#22c55e",
    "#10b981",
    "#14b8a6",
    "#06b6d4",
    "#38bdf8",
    "#3b82f6",
    "#2563eb",
    "#6366f1",
    "#8b5cf6",
    "#a855f7",
    "#d946ef",
    "#ec4899",
    "#f43f5e",
    "#fda4af",
  ];

  const defaultDrawToolSettings = {
    pen: {
      color: "#ff0000",
      size: 6,
      opacity: 1,
      sharpness: 1,
      brush: "round",
    },
    pencil: {
      color: "#111827",
      size: 4,
      opacity: 0.82,
      sharpness: 0.45,
      brush: "round",
    },
    highlighter: {
      color: "#facc15",
      size: 18,
      opacity: 0.34,
      sharpness: 0.8,
      brush: "marker",
    },
    aiShapePen: {
      color: "#38bdf8",
      size: 4,
      opacity: 1,
      sharpness: 0.8,
      brush: "flat",
    },
    aiTextPen: { color: "#f59e0b", size: 3, opacity: 0.9, brush: "flat" },
    emoji: {
      color: "#ff0000",
      size: 28,
      opacity: 1,
      sharpness: 1,
      brush: "emoji",
      emoji: "❤️",
    },
  };

  let drawToolSettings = defaultDrawToolSettings;
  try {
    const savedSettings = localStorage.getItem("infiboard:drawToolSettings");
    if (savedSettings) {
      drawToolSettings = JSON.parse(savedSettings);
    }
  } catch (e) {}

  if (!drawToolSettings.emoji) {
    drawToolSettings.emoji = {
      color: "#ff0000",
      size: 28,
      opacity: 1,
      sharpness: 1,
      brush: "emoji",
      emoji: "❤️",
    };
  }

  // Sanitize any deprecated brush settings (wand) to modern flat brush
  Object.values(drawToolSettings).forEach((setting) => {
    if (setting && setting.brush === "wand") {
      setting.brush = "flat";
    }
  });

  if (drawToolSettings.pen && (!drawToolSettings.pen.brush || drawToolSettings.pen.brush === "pencil" || drawToolSettings.pen.brush === "wand")) {
    drawToolSettings.pen.brush = "round";
  }

  const shapeSettings = { color: "#38bdf8", size: 5, opacity: 1 };
  const lineSettings = { color: "#38bdf8", size: 4, opacity: 1 };
  const textSettings = {
    color: "#111827",
    size: 30,
    bold: false,
    italic: false,
    text: "Text",
  };

  function setStatus(text) {
    if (statusEl) statusEl.dataset.statusMessage = text || "";
  }

  function appConfirm(
    message,
    title = "INFI-BOARD",
    okText = "OK",
    okClass = "success",
  ) {
    return new Promise((resolve) => {
      const backdrop = document.createElement("div");
      backdrop.className = "app-dialog-backdrop";
      backdrop.innerHTML = `
          <div class="app-dialog" role="dialog" aria-modal="true" aria-label="${title}">
            <div class="app-dialog-head">${title}</div>
            <div class="app-dialog-body">${message}</div>
            <div class="app-dialog-actions">
              <button class="darkbtn" data-dialog-action="cancel">Cancel</button>
              <button class="${okClass}" data-dialog-action="ok">${okText}</button>
            </div>
          </div>
        `;

      const close = (value) => {
        document.removeEventListener("keydown", keyHandler);
        backdrop.remove();
        resolve(value);
      };

      backdrop.addEventListener("click", (event) => {
        if (event.target === backdrop) close(false);
        const action = event.target.closest("[data-dialog-action]")?.dataset
          .dialogAction;
        if (action === "ok") close(true);
        if (action === "cancel") close(false);
      });

      const keyHandler = (event) => {
        if (event.key === "Escape") {
          close(false);
        }
        if (event.key === "Enter") {
          close(true);
        }
      };
      document.addEventListener("keydown", keyHandler);

      document.body.appendChild(backdrop);
      backdrop.querySelector('[data-dialog-action="ok"]').focus();
    });
  }

  function appPrompt(
    message,
    defaultValue = "",
    title = "INFI-BOARD",
    options = {},
  ) {
    return new Promise((resolve) => {
      const inputType = options.inputType === "password" ? "password" : "text";
      const placeholderAttr = options.placeholder
        ? ` placeholder="${escapeHtml(options.placeholder)}"`
        : "";
      const backdrop = document.createElement("div");
      backdrop.className = "app-dialog-backdrop";
      backdrop.innerHTML = `
          <div class="app-dialog" role="dialog" aria-modal="true" aria-label="${escapeHtml(title)}">
            <div class="app-dialog-head">${escapeHtml(title)}</div>
            <div class="app-dialog-body">
              <div style="margin-bottom:10px; color:#e2e8f0; font-size:13px;">${message}</div>
              <input type="${inputType}" id="appPromptInput" value="${escapeHtml(defaultValue)}"${placeholderAttr} autocomplete="off" style="width:100%; height:38px; padding:0 12px; border-radius:8px; background:rgba(255,255,255,0.08); border:1px solid rgba(255,255,255,0.2); color:#fff; font-size:13px; outline:none;" />
            </div>
            <div class="app-dialog-actions">
              <button class="darkbtn" data-dialog-action="cancel">Cancel</button>
              <button class="success" data-dialog-action="ok">OK</button>
            </div>
          </div>
        `;

      const input = backdrop.querySelector("#appPromptInput");
      const close = (val) => {
        document.removeEventListener("keydown", keyHandler);
        backdrop.remove();
        resolve(val);
      };

      backdrop.addEventListener("click", (event) => {
        if (event.target === backdrop) close(null);
        const action = event.target.closest("[data-dialog-action]")?.dataset
          .dialogAction;
        if (action === "ok") close(input.value.trim());
        if (action === "cancel") close(null);
      });

      const keyHandler = (event) => {
        if (event.key === "Escape") close(null);
        if (event.key === "Enter") close(input.value.trim());
      };
      document.addEventListener("keydown", keyHandler);

      document.body.appendChild(backdrop);
      input.focus();
      input.select();
    });
  }

  function appAlert(message, title = "INFI-BOARD") {
    return new Promise((resolve) => {
      const backdrop = document.createElement("div");
      backdrop.className = "app-dialog-backdrop";
      backdrop.innerHTML = `
          <div class="app-dialog" role="alertdialog" aria-modal="true" aria-label="${title}">
            <div class="app-dialog-head">${title}</div>
            <div class="app-dialog-body">${message}</div>
            <div class="app-dialog-actions">
              <button class="success" data-dialog-action="ok">OK</button>
            </div>
          </div>
        `;

      const close = () => {
        document.removeEventListener("keydown", keyHandler);
        backdrop.remove();
        resolve();
      };

      backdrop.addEventListener("click", (event) => {
        if (event.target.closest('[data-dialog-action="ok"]')) close();
      });

      const keyHandler = (event) => {
        if (event.key === "Escape" || event.key === "Enter") close();
      };
      document.addEventListener("keydown", keyHandler);

      document.body.appendChild(backdrop);
      backdrop.querySelector('[data-dialog-action="ok"]').focus();
    });
  }

  const DRAW_POPOVER_EMOJIS = [
    "❤️",
    "⭐",
    "🌟",
    "🔥",
    "✅",
    "❌",
    "👍",
    "🏆",
    "💡",
    "🎯",
    "🚀",
    "💯",
    "👑",
    "👏",
    "✨",
    "⚠️",
    "❓",
    "🧠",
    "🎉",
    "💪",
    "😊",
    "😎",
    "😍",
    "🤔",
    "📌",
    "📚",
    "🎓",
    "💎",
  ];

  // Paintbrush-studio 14 vibrant color swatches (3x5 grid with 15th cell = colour wheel trigger).
  const DRAW_POPOVER_PALETTE = [
    { color: "#ff0000", name: "Red" },
    { color: "#f97316", name: "Orange" },
    { color: "#eab308", name: "Yellow" },
    { color: "#22c55e", name: "Green" },
    { color: "#2563eb", name: "Royal Blue" },
    { color: "#0ea5e9", name: "Sky Blue" },
    { color: "#06b6d4", name: "Cyan" },
    { color: "#d946ef", name: "Magenta" },
    { color: "#15803d", name: "Forest Green" },
    { color: "#000000", name: "Black" },
    { color: "#6b7280", name: "Slate Gray" },
    { color: "#ffffff", name: "White" },
    { color: "#2dd4bf", name: "Turquoise" },
    { color: "#c084fc", name: "Lavender" },
  ];

  // The brush tray replaces the old tab row: each tool icon picks a tip and,
  // where it matters, the drawing tool that tip belongs to.
  const DRAW_TRAY_TOOLS = {
    pen: "pen",
    round: "pen",
    pencil: "pen",
    flat: "pen",
    marker: "highlighter",
    chinese: "pen",
    chalk: "pen",
    laser: "laser",
    emoji: "emoji",
  };

  // Which brush a freshly-selected tool starts with (only if not saved yet).
  function defaultBrushForTool(tool) {
    if (tool === "highlighter") return "marker";
    if (tool === "emoji") return "emoji";
    if (tool === "laser") return "laser";
    return "round";
  }

  function drawBrushTipOnCanvas(ctx, brush, color) {
    ctx.fillStyle = "#64748b";
    ctx.fillRect(13, 20, 14, 5);
    ctx.fillStyle = "#94a3b8";
    ctx.fillRect(15, 25, 10, 12);
    ctx.fillStyle = color;
    switch (brush) {
      case "flat":
        ctx.beginPath();
        ctx.moveTo(12, 37);
        ctx.lineTo(11, 50);
        ctx.lineTo(29, 50);
        ctx.lineTo(28, 37);
        ctx.closePath();
        ctx.fill();
        break;
      case "marker":
        ctx.beginPath();
        ctx.moveTo(14, 37);
        ctx.lineTo(17, 50);
        ctx.lineTo(27, 50);
        ctx.lineTo(26, 37);
        ctx.closePath();
        ctx.fill();
        break;
      case "chinese":
        ctx.beginPath();
        ctx.moveTo(15, 37);
        ctx.quadraticCurveTo(20, 54, 25, 37);
        ctx.closePath();
        ctx.fill();
        break;
      case "chalk":
        ctx.fillRect(12, 37, 16, 11);
        break;
      case "pencil":
        ctx.beginPath();
        ctx.moveTo(15, 37);
        ctx.lineTo(20, 51);
        ctx.lineTo(25, 37);
        ctx.closePath();
        ctx.fill();
        ctx.fillStyle = "#1f2937";
        ctx.beginPath();
        ctx.moveTo(18.4, 46.4);
        ctx.lineTo(20, 51);
        ctx.lineTo(21.6, 46.4);
        ctx.closePath();
        ctx.fill();
        break;
      case "wand":
        ctx.beginPath();
        ctx.moveTo(20, 38);
        ctx.lineTo(22.6, 45.4);
        ctx.lineTo(30, 48);
        ctx.lineTo(22.6, 50.6);
        ctx.lineTo(20, 58);
        ctx.lineTo(17.4, 50.6);
        ctx.lineTo(10, 48);
        ctx.lineTo(17.4, 45.4);
        ctx.closePath();
        ctx.fill();
        break;
      default:
        ctx.beginPath();
        ctx.moveTo(16, 37);
        ctx.lineTo(20, 50);
        ctx.lineTo(24, 37);
        ctx.closePath();
        ctx.fill();
    }
  }

  function colorLuminance(color) {
    if (!color || typeof color !== "string") return 0.5;
    const raw = color.trim();
    if (!raw.startsWith("#")) return 0.5;
    let hex = raw.slice(1);
    if (hex.length === 3) {
      hex = hex[0] + hex[0] + hex[1] + hex[1] + hex[2] + hex[2];
    }
    if (hex.length !== 6) return 0.5;
    const r = parseInt(hex.slice(0, 2), 16) / 255;
    const g = parseInt(hex.slice(2, 4), 16) / 255;
    const b = parseInt(hex.slice(4, 6), 16) / 255;
    if (Number.isNaN(r) || Number.isNaN(g) || Number.isNaN(b)) return 0.5;
    return 0.2126 * r + 0.7152 * g + 0.0722 * b;
  }

  // Redraw the transparent centered live-dot preview over .pb-preview-wrap's circular checkerboard.
  function refreshDrawSizePreview() {
    const c = document.getElementById("drawSizePreview");
    if (!c) return;
    const ctx = c.getContext("2d");
    if (!ctx) return;
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    const size =
      Number(c.dataset.previewSize) || parseInt(c.getAttribute("width"), 10) || 44;
    if (!c.dataset.previewSize) c.dataset.previewSize = String(size);
    const targetPx = Math.round(size * dpr);
    if (c.width !== targetPx || c.height !== targetPx) {
      c.width = targetPx;
      c.height = targetPx;
    }
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, size, size);

    const cx = size / 2;
    const cy = size / 2;
    const outerR = size / 2 - 1;

    ctx.save();
    ctx.beginPath();
    ctx.arc(cx, cy, outerR, 0, Math.PI * 2);
    ctx.clip();

    const isLaser = currentTool === "laser";
    const settings =
      drawToolSettings[activeDrawTool] || defaultDrawToolSettings.pen;
    const color = isLaser
      ? laserColor || "#ef4444"
      : settings.color || "#ff0000";
    const brush = isLaser
      ? "laser"
      : settings.brush || defaultBrushForTool(activeDrawTool);
    const rawSize = isLaser
      ? Number(laserSize) || 20
      : Number(settings.size) || 6;
    const opacity = isLaser
      ? 1
      : Math.max(0.05, Math.min(1, Number(settings.opacity ?? 1)));

    if (brush === "emoji") {
      const emojiPx = Math.max(14, Math.min(size * 0.72, 12 + rawSize * 0.65));
      ctx.globalAlpha = opacity;
      ctx.font =
        emojiPx +
        "px 'Apple Color Emoji', 'Segoe UI Emoji', 'Noto Color Emoji', sans-serif";
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.fillText(settings.emoji || activeSelectedEmoji, cx, cy + 1);
    } else {
      const maxDot = Math.max(8, size - 8);
      const ratio = Math.max(0, Math.min(1, (rawSize - 1) / 45));
      const dotR = (3 + ratio * (maxDot - 3)) / 2;

      if (isLaser) {
        ctx.save();
        ctx.globalAlpha = 0.42;
        ctx.fillStyle = color;
        ctx.beginPath();
        ctx.arc(cx, cy, Math.min(outerR - 1, dotR + 3.5), 0, Math.PI * 2);
        ctx.fill();
        ctx.restore();
      }

      ctx.globalAlpha = opacity;
      ctx.fillStyle = color;
      ctx.beginPath();
      ctx.arc(cx, cy, dotR, 0, Math.PI * 2);
      ctx.fill();

      if (colorLuminance(color) < 0.14) {
        ctx.globalAlpha = Math.max(0.32, opacity);
        ctx.strokeStyle = "rgba(255, 255, 255, 0.34)";
        ctx.lineWidth = 1;
        ctx.stroke();
      }
    }
    ctx.restore();
  }

  const DRAW_ICON_PATHS = {
    pen: "assets/icons/pen.png",
    round: "assets/icons/pen.png",
    pencil: "assets/icons/pen.png",
    flat: "assets/icons/flat-marker.png",
    highlighter: "assets/icons/highlighter.png",
    marker: "assets/icons/marker.png",
    chinese: "assets/icons/chinese-pen.png",
    chalk: "assets/icons/chalk.png",
    laser: "assets/icons/laser-pen.png",
  };
  const RECOLORABLE_BRUSH_SOURCES = {
    pen: "assets/icons/pen.png",
    flat: "assets/icons/flat-marker.png",
    marker: "assets/icons/marker.png",
    highlighter: "assets/icons/highlighter.png",
    chinese: "assets/icons/chinese-pen.png",
    chalk: "assets/icons/chalk.png",
  };
  const _brushBaseDecodes = {};
  const _brushRecolorCache = new Map();
  const MAX_BRUSH_RECOLOR_CACHE = 96;
  let _activeBrushTintHex = "#ff0000";
  let _brushTintTainted = false;
  let _brushTintRaf = 0;
  let _pendingBrushTintHex = "";
  let _preferHighlighterDockIcon = false;

  function normalizeTintHex(hex) {
    if (typeof hex !== "string") return "#ff0000";
    let clean = hex.trim();
    if (!clean.startsWith("#")) return "#ff0000";
    if (clean.length === 4) {
      clean =
        "#" +
        clean[1] +
        clean[1] +
        clean[2] +
        clean[2] +
        clean[3] +
        clean[3];
    }
    return /^#[0-9a-f]{6}$/i.test(clean) ? clean.toLowerCase() : "#ff0000";
  }

  function smoothstepRange(edge0, edge1, x) {
    const t = Math.max(0, Math.min(1, (x - edge0) / (edge1 - edge0)));
    return t * t * (3 - 2 * t);
  }

  function rgbNormToHsv(r, g, b) {
    const max = Math.max(r, g, b);
    const min = Math.min(r, g, b);
    const d = max - min;
    let h = 0;
    if (d > 0) {
      if (max === r) h = 60 * (((g - b) / d) % 6);
      else if (max === g) h = 60 * ((b - r) / d + 2);
      else h = 60 * ((r - g) / d + 4);
      if (h < 0) h += 360;
    }
    return { h, s: max > 0 ? d / max : 0, v: max };
  }

  function hsvToRgbBytes(h, s, v) {
    const c = v * s;
    const x = c * (1 - Math.abs(((h / 60) % 2) - 1));
    const m = v - c;
    let r = 0,
      g = 0,
      b = 0;
    if (h < 60) {
      r = c;
      g = x;
    } else if (h < 120) {
      r = x;
      g = c;
    } else if (h < 180) {
      g = c;
      b = x;
    } else if (h < 240) {
      g = x;
      b = c;
    } else if (h < 300) {
      r = x;
      b = c;
    } else {
      r = c;
      b = x;
    }
    return [
      Math.max(0, Math.min(255, Math.round((r + m) * 255))),
      Math.max(0, Math.min(255, Math.round((g + m) * 255))),
      Math.max(0, Math.min(255, Math.round((b + m) * 255))),
    ];
  }

  function loadDecodedBrushBase(brushKey) {
    if (_brushBaseDecodes[brushKey]) return _brushBaseDecodes[brushKey];
    const src = RECOLORABLE_BRUSH_SOURCES[brushKey];
    if (!src) return null;
    const entry = { status: "loading", promise: null, data: null };
    entry.promise = new Promise((resolve) => {
      const img = new Image();
      img.onload = () => {
        try {
          const w = img.naturalWidth || 256;
          const h = img.naturalHeight || 256;
          const canvas = document.createElement("canvas");
          canvas.width = w;
          canvas.height = h;
          const ctx = canvas.getContext("2d", { willReadFrequently: true });
          ctx.drawImage(img, 0, 0, w, h);
          const imageData = ctx.getImageData(0, 0, w, h);
          const raw = imageData.data;
          const len = w * h;
          const mask = new Float32Array(len);
          const lum = new Float32Array(len);
          const isChinese = brushKey === "chinese";
          const yScale = 256 / Math.max(1, h);

          for (let i = 0; i < len; i++) {
            const p = i * 4;
            if (raw[p + 3] <= 4) continue;
            const r = raw[p] / 255;
            const g = raw[p + 1] / 255;
            const b = raw[p + 2] / 255;
            const { h: hd, s } = rgbNormToHsv(r, g, b);
            let wMask = 0;
            if (isChinese) {
              const y256 = Math.floor(i / w) * yScale;
              if (y256 <= 38) {
                const yFade = 1 - smoothstepRange(30, 36.5, y256);
                if (yFade > 0 && (hd <= 19 || hd >= 332)) {
                  const hW =
                    hd <= 11 || hd >= 340
                      ? 1
                      : 1 - smoothstepRange(11, 19, hd);
                  const sW = smoothstepRange(0.28, 0.45, s);
                  wMask = yFade * hW * sW;
                }
              }
            } else if (hd >= 135 && hd <= 275) {
              const hW =
                smoothstepRange(135, 152, hd) *
                (1 - smoothstepRange(255, 275, hd));
              const sW = smoothstepRange(0.11, 0.24, s);
              wMask = hW * sW;
            }
            if (wMask > 0.005) {
              mask[i] = wMask;
              lum[i] = 0.299 * r + 0.587 * g + 0.114 * b;
            }
          }

          entry.data = { raw, mask, lum, width: w, height: h };
          entry.status = "ready";
        } catch (err) {
          _brushTintTainted = true;
          entry.status = "error";
        }
        resolve(entry);
      };
      img.onerror = () => {
        entry.status = "error";
        resolve(entry);
      };
      img.src = src;
    });
    _brushBaseDecodes[brushKey] = entry;
    return entry;
  }

  let _recolorScratchCanvas = null;
  let _recolorScratchCtx = null;

  function renderTintedBrushDataUrl(brushKey, hex) {
    const normHex = normalizeTintHex(hex);
    const cacheKey = brushKey + ":" + normHex;
    if (_brushRecolorCache.has(cacheKey)) {
      return _brushRecolorCache.get(cacheKey);
    }
    const base = loadDecodedBrushBase(brushKey);
    if (!base || base.status !== "ready" || !base.data) return null;

    const { raw, mask, lum, width, height } = base.data;
    if (!_recolorScratchCanvas) {
      _recolorScratchCanvas = document.createElement("canvas");
      _recolorScratchCtx = _recolorScratchCanvas.getContext("2d");
    }
    if (
      _recolorScratchCanvas.width !== width ||
      _recolorScratchCanvas.height !== height
    ) {
      _recolorScratchCanvas.width = width;
      _recolorScratchCanvas.height = height;
    }

    const outImg = _recolorScratchCtx.createImageData(width, height);
    const out = outImg.data;
    out.set(raw);

    const tr = parseInt(normHex.slice(1, 3), 16) / 255;
    const tg = parseInt(normHex.slice(3, 5), 16) / 255;
    const tb = parseInt(normHex.slice(5, 7), 16) / 255;
    const { h: th, s: ts, v: tv } = rgbNormToHsv(tr, tg, tb);
    const tLum = 0.299 * tr + 0.587 * tg + 0.114 * tb;
    const isAchromatic = ts < 0.08;
    const len = width * height;

    for (let i = 0; i < len; i++) {
      const w = mask[i];
      if (w <= 0) continue;
      const srcLum = lum[i];
      let nr, ng, nb;
      if (isAchromatic) {
        let nl;
        if (tv < 0.18) {
          // Glossy shaded charcoal-black so dark tools stay 3D & crisp on #0b101b
          nl = 0.1 + srcLum * 0.28 + Math.max(0, srcLum - 0.58) * 0.42;
        } else if (tv > 0.88) {
          // Shaded pearl-white preserving cylinder depth
          nl = 0.62 + srcLum * 0.36;
        } else {
          nl = tv * (0.45 + srcLum * 0.78);
        }
        const byte = Math.max(0, Math.min(255, Math.round(nl * 255)));
        nr = ng = nb = byte;
      } else {
        const shadedV = Math.min(1, tv * (0.38 + 1.05 * srcLum));
        const spec = Math.max(0, (srcLum - 0.62) / 0.38);
        const sat = ts * (spec === 0 ? 0.94 : 1 - 0.42 * spec);
        const finalV = Math.min(1, shadedV + spec * 0.26 * (1 - tLum * 0.5));
        [nr, ng, nb] = hsvToRgbBytes(th, sat, finalV);
      }
      const p = i * 4;
      if (w >= 0.995) {
        out[p] = nr;
        out[p + 1] = ng;
        out[p + 2] = nb;
      } else {
        const inv = 1 - w;
        out[p] = Math.round(raw[p] * inv + nr * w);
        out[p + 1] = Math.round(raw[p + 1] * inv + ng * w);
        out[p + 2] = Math.round(raw[p + 2] * inv + nb * w);
      }
    }

    _recolorScratchCtx.putImageData(outImg, 0, 0);
    const dataUrl = _recolorScratchCanvas.toDataURL("image/png");
    if (_brushRecolorCache.size >= MAX_BRUSH_RECOLOR_CACHE) {
      const oldestKey = _brushRecolorCache.keys().next().value;
      if (oldestKey !== undefined) _brushRecolorCache.delete(oldestKey);
    }
    _brushRecolorCache.set(cacheKey, dataUrl);
    return dataUrl;
  }

  function applyTintedSrcToImage(imgEl, brushKey, hex) {
    if (!imgEl) return;
    const baseSrc = DRAW_ICON_PATHS[brushKey] || DRAW_ICON_PATHS.pen;
    if (!RECOLORABLE_BRUSH_SOURCES[brushKey]) {
      if (imgEl.dataset.fallbackFilter) {
        imgEl.style.filter = "";
        delete imgEl.dataset.fallbackFilter;
      }
      if (imgEl.getAttribute("src") !== baseSrc) {
        imgEl.setAttribute("src", baseSrc);
      }
      return;
    }

    const normHex = normalizeTintHex(hex);
    const dataUrl = _brushTintTainted
      ? null
      : renderTintedBrushDataUrl(brushKey, normHex);
    if (dataUrl) {
      if (imgEl.dataset.fallbackFilter) {
        imgEl.style.filter = "";
        delete imgEl.dataset.fallbackFilter;
      }
      if (imgEl.getAttribute("src") !== dataUrl) {
        imgEl.setAttribute("src", dataUrl);
      }
      return;
    }

    if (_brushTintTainted) {
      if (imgEl.getAttribute("src") !== baseSrc) {
        imgEl.setAttribute("src", baseSrc);
      }
      const { h, s, v } = hexToHsv(normHex);
      let filterVal = "";
      if (s < 0.1) {
        filterVal =
          v < 0.25
            ? "grayscale(1) brightness(0.45) contrast(1.15)"
            : v > 0.85
              ? "grayscale(1) brightness(1.45)"
              : "grayscale(1) brightness(" + (0.6 + v * 0.7).toFixed(2) + ")";
      } else {
        const deg = Math.round(h - 215);
        filterVal =
          "hue-rotate(" +
          deg +
          "deg) saturate(" +
          (0.85 + s * 0.4).toFixed(2) +
          ")";
      }
      imgEl.style.filter = filterVal;
      imgEl.dataset.fallbackFilter = "1";
      return;
    }

    const entry = loadDecodedBrushBase(brushKey);
    if (entry && entry.promise) {
      entry.promise.then(() => {
        if (
          _activeBrushTintHex === normHex ||
          _brushTintTainted
        ) {
          applyTintedSrcToImage(imgEl, brushKey, _activeBrushTintHex);
        }
      });
    }
  }

  function applyDynamicBrushIcons(hex) {
    const normHex = normalizeTintHex(hex);
    _activeBrushTintHex = normHex;
    ["pen", "flat", "marker", "chinese", "chalk"].forEach((brushKey) => {
      const img = document.querySelector(
        `#pbBrushTray [data-brush="${brushKey}"] img`,
      );
      if (img) applyTintedSrcToImage(img, brushKey, normHex);
    });
    syncPenDockIcon();
  }

  function syncDynamicBrushIcons(hex, immediate = true) {
    const normHex = normalizeTintHex(hex);
    _pendingBrushTintHex = normHex;
    if (immediate) {
      if (_brushTintRaf) {
        cancelAnimationFrame(_brushTintRaf);
        _brushTintRaf = 0;
      }
      applyDynamicBrushIcons(normHex);
      return;
    }
    if (_brushTintRaf) return;
    _brushTintRaf = requestAnimationFrame(() => {
      _brushTintRaf = 0;
      applyDynamicBrushIcons(_pendingBrushTintHex || _activeBrushTintHex);
    });
  }

  /** Syncs the bottom dock draw button icon with the active brush or highlighter mode. */
  function syncPenDockIcon() {
    const img = document.getElementById("penBtnIcon");
    if (!img) return;
    const rawKey =
      currentTool === "laser"
        ? "laser"
        : activeDrawTool === "highlighter" && _preferHighlighterDockIcon
          ? "highlighter"
          : currentBrush;
    const key =
      rawKey === "round" || rawKey === "pencil" ? "pen" : rawKey;
    applyTintedSrcToImage(img, key, _activeBrushTintHex);
  }

  // The studio header names the brush that is currently selected.
  const DRAW_BRUSH_NAMES = {
    pen: "Smooth Pen",
    round: "Smooth Pen",
    pencil: "Smooth Pen",
    flat: "Flat brush",
    marker: "Marker",
    chinese: "Chinese brush",
    chalk: "Chalk",
    laser: "Laser Pointer",
    emoji: "Emoji stamp",
  };

  function refreshDrawPopoverHeader() {
    const settings =
      drawToolSettings[activeDrawTool] || defaultDrawToolSettings.pen;
    const brush = settings.brush || defaultBrushForTool(activeDrawTool);
    const title = document.getElementById("drawPopoverTitle");
    if (title) title.textContent = DRAW_BRUSH_NAMES[brush] || "Paintbrush";
    const pop = document.getElementById("drawPopover");
    if (pop) {
      pop.dataset.mode = activeDrawTool;
      pop.classList.toggle("is-emoji-mode", activeDrawTool === "emoji");
    }
    refreshDrawSizePreview();
  }

  let activeSelectedEmoji = "❤️";

  function renderEmojiStampToDataUrl(emojiChar) {
    const c = document.createElement("canvas");
    c.width = 220;
    c.height = 220;
    const ctx = c.getContext("2d");
    ctx.font =
      "155px 'Apple Color Emoji', 'Segoe UI Emoji', 'Noto Color Emoji', sans-serif";
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText(emojiChar, 110, 118);
    return c.toDataURL("image/png");
  }

  async function stampEmojiAtCanvasPoint(
    point,
    emojiChar = activeSelectedEmoji,
  ) {
    if (!point || !drawCanvas) return;
    if (!pageItems.length) {
      if (typeof addBlankPage === "function") {
        await addBlankPage("default");
      }

      // Recompute the canvas point after ensuring a page exists.
      if (typeof getCanvasPoint === "function") {
        const syntheticEvent = {
          clientX: point._clientX ?? point.clientX,
          clientY: point._clientY ?? point.clientY,
        };
        if (syntheticEvent.clientX != null && syntheticEvent.clientY != null) {
          const repaired = getCanvasPoint(syntheticEvent);
          if (repaired) point = repaired;
        }
      }
    }
    const dataUrl = renderEmojiStampToDataUrl(emojiChar);
    const sizeSetting = Number(
      drawToolSettings.emoji?.size || currentSize || 24,
    );
    const wRatio = Math.max(
      0.045,
      Math.min(0.24, 0.035 + sizeSetting * 0.0032),
    );
    const aspect =
      Math.max(1, drawCanvas.clientWidth) /
      Math.max(1, drawCanvas.clientHeight);
    const hRatio = wRatio * aspect;

    const sx = clamp01(point.x - wRatio / 2);
    const sy = clamp01(point.y - hRatio / 2);

    const stickerObj = {
      id: createId("image"),
      kind: "image",
      src: dataUrl,
      start: { x: sx, y: sy },
      end: { x: clamp01(sx + wRatio), y: clamp01(sy + hRatio) },
      opacity: drawToolSettings.emoji?.opacity ?? currentOpacity ?? 1,
      strokeColor: "transparent",
      sizeRatio: 0,
    };

    pushAnnotation(stickerObj);
    strokesBaseValid = false;
    drawAnnotations();
    setStatus(`Emoji added: ${emojiChar}`);
  }

  function setupEmojiTabInDrawPopover() {
    document.getElementById("infiEmojiWidgetWrap")?.remove();

    const drawPopover = document.getElementById("drawPopover");
    if (!drawPopover) return;

    if (!drawToolSettings.emoji) {
      drawToolSettings.emoji = {
        color: "#ff0000",
        size: 24,
        opacity: 1,
        sharpness: 1,
        brush: "round",
        emoji: "❤️",
      };
    }

    const paletteBox = drawPopover.querySelector(".pb-palette-box");
    if (!paletteBox) return;
    const colorGrid = drawPopover.querySelector("#quickColors");
    const ringPanel = drawPopover.querySelector("#pbColorRing");

    let emojiGridContainer = document.getElementById("drawPopoverEmojiGrid");
    if (!emojiGridContainer) {
      emojiGridContainer = document.createElement("div");
      emojiGridContainer.id = "drawPopoverEmojiGrid";
      emojiGridContainer.className = "pb-emoji-grid";
      emojiGridContainer.innerHTML = DRAW_POPOVER_EMOJIS.map(
        (emo) => `
          <button type="button" class="emoji-dot-btn ${emo === activeSelectedEmoji ? "active" : ""}" data-draw-emoji="${emo}" title="Insert ${emo}">${emo}</button>
        `,
      ).join("");
      const slot =
        drawPopover.querySelector("#drawPopoverEmojiSlot") || paletteBox;
      slot.appendChild(emojiGridContainer);

      emojiGridContainer
        .querySelectorAll("[data-draw-emoji]")
        .forEach((btn) => {
          btn.addEventListener("click", (e) => {
            e.preventDefault();
            e.stopPropagation();
            activeSelectedEmoji = btn.dataset.drawEmoji;
            if (drawToolSettings.emoji)
              drawToolSettings.emoji.emoji = activeSelectedEmoji;
            emojiGridContainer
              .querySelectorAll("[data-draw-emoji]")
              .forEach((b) => {
                b.classList.toggle("active", b === btn);
              });
            setActiveDrawTool("emoji");
            syncDrawControls();
            closePopovers();
          });
        });
    }

    // Strict mutual exclusivity between the colour tiles and the emoji grid.
    // For every writing brush (pencil/flat/marker/chinese/round/wand/chalk) the
    // colour tiles stay visible and the emoji grid is hidden; ONLY the emoji
    // stamp tool swaps them so the right black column never stretches or
    // overflows and the left brush tray never leaves a giant empty grey gap.
    const isEmojiMode = activeDrawTool === "emoji";
    drawPopover.dataset.mode = activeDrawTool;
    drawPopover.classList.toggle("is-emoji-mode", isEmojiMode);

    if (colorGrid) {
      colorGrid.style.setProperty("display", isEmojiMode ? "none" : "grid", "important");
      colorGrid.setAttribute("data-visible", isEmojiMode ? "false" : "true");
    }
    if (emojiGridContainer) {
      emojiGridContainer.style.setProperty("display", isEmojiMode ? "grid" : "none", "important");
      emojiGridContainer.setAttribute(
        "data-visible",
        isEmojiMode ? "true" : "false",
      );
    }
    const slot = drawPopover.querySelector("#drawPopoverEmojiSlot");
    if (slot) {
      slot.style.setProperty("display", isEmojiMode ? "block" : "none", "important");
      slot.setAttribute("data-visible", isEmojiMode ? "true" : "false");
    }
    // Leaving emoji mode must not re-open the ring; opening it is the ring
    // button's job, so only hide it while the colour tiles are swapped out.
    if (ringPanel && isEmojiMode) {
      ringPanel.classList.add("hidden");
      document
        .getElementById("drawEyedropperBtn")
        ?.setAttribute("aria-expanded", "false");
    }

    refreshDrawPopoverHeader();
  }

  let __emojiSetupOnce = false;
  function onceIfEmojiReady() {
    if (__emojiSetupOnce) return;
    __emojiSetupOnce = true;
  }

  function createId(prefix = "id") {
    return (
      prefix +
      "_" +
      Date.now().toString(36) +
      "_" +
      Math.random().toString(36).slice(2, 8)
    );
  }

  function currentItem() {
    return pageItems[currentIndex] || null;
  }

  function currentPageId() {
    const item = currentItem();
    return item ? item.id : "";
  }

  // ============================================
  // 🪄 FEATURE 1: AI PEN-TO-SHAPE (SMART SHAPE RECOGNITION)
  // ============================================
  // Shape snapping belongs to the dedicated "Shape Pen" tool only. Ordinary
  // Pen / Pencil / Highlighter strokes are committed exactly as written, so
  // handwriting such as "o" or "0" is never turned into a vector circle.
  function isSmartShapeEnabled(strokeTool) {
    return strokeTool === "aiShapePen";
  }

  function tryRecognizeSmartShape(stroke) {
    const writerTool = stroke.tool === "aiShapePen";
    if (
      !isSmartShapeEnabled(stroke.tool) ||
      !writerTool ||
      !stroke.points ||
      stroke.points.length < 5 ||
      stroke.points.length > 400
    ) {
      return stroke;
    }

    const pts = stroke.points;
    const first = pts[0];
    const last = pts[pts.length - 1];
    const startEndDist = Math.hypot(last.x - first.x, last.y - first.y);

    let totalLength = 0;
    let minX = pts[0].x,
      maxX = pts[0].x,
      minY = pts[0].y,
      maxY = pts[0].y;
    for (let i = 1; i < pts.length; i++) {
      totalLength += Math.hypot(
        pts[i].x - pts[i - 1].x,
        pts[i].y - pts[i - 1].y,
      );
      minX = Math.min(minX, pts[i].x);
      maxX = Math.max(maxX, pts[i].x);
      minY = Math.min(minY, pts[i].y);
      maxY = Math.max(maxY, pts[i].y);
    }

    if (totalLength <= 0.001) return stroke;

    const width = maxX - minX;
    const height = maxY - minY;
    if (width < 0.015 && height < 0.015) return stroke;

    if (startEndDist / totalLength > 0.88) {
      setStatus("🪄 Converted to Straight Line");
      return {
        id: stroke.id || createId("line"),
        kind: "line",
        start: { x: first.x, y: first.y },
        end: { x: last.x, y: last.y },
        color: stroke.color || "#ffffff",
        opacity: stroke.opacity,
        sizeRatio: stroke.sizeRatio || 3 / Math.max(1, drawCanvas.clientWidth),
        sharpness: stroke.sharpness,
        lineStyle: "straight",
      };
    }

    if (startEndDist < 0.12 || startEndDist / totalLength < 0.25) {
      const cx = (minX + maxX) / 2;
      const cy = (minY + maxY) / 2;
      const aspect = width / height;

      let avgDist = 0;
      const dists = pts.map((p) => {
        const d = Math.hypot((p.x - cx) / width, (p.y - cy) / height);
        avgDist += d;
        return d;
      });
      avgDist /= pts.length;

      let distVariance = 0;
      dists.forEach((d) => {
        distVariance += Math.abs(d - avgDist);
      });
      distVariance /= pts.length;

      // Triangle wins before the rectangle fallback: a 3-corner loop encloses
      // well under half its bounding box.
      let filledArea = 0;
      for (let i = 0; i < pts.length; i++) {
        const p1 = pts[i],
          p2 = pts[(i + 1) % pts.length];
        filledArea += p1.x * p2.y - p2.x * p1.y;
      }
      filledArea = Math.abs(filledArea) / 2;
      const fillRatio = filledArea / Math.max(0.000001, width * height);

      if (fillRatio > 0.3 && fillRatio < 0.48) {
        setStatus("🪄 Converted to Triangle");
        return {
          id: stroke.id || createId("shape"),
          kind: "shape",
          shape: "triangle",
          start: { x: minX, y: minY },
          end: { x: maxX, y: maxY },
          color: stroke.color || "#ffffff",
          opacity: stroke.opacity,
          sizeRatio:
            stroke.sizeRatio || 3 / Math.max(1, drawCanvas.clientWidth),
          sharpness: stroke.sharpness,
        };
      }

      if (distVariance < 0.14) {
        const shapeType = Math.abs(aspect - 1) < 0.25 ? "circle" : "ellipse";
        setStatus(
          `🪄 Converted to ${shapeType === "circle" ? "Perfect Circle" : "Ellipse"}`,
        );
        return {
          id: stroke.id || createId("shape"),
          kind: "shape",
          shape: shapeType,
          start: { x: minX, y: minY },
          end: { x: maxX, y: maxY },
          color: stroke.color || "#ffffff",
          opacity: stroke.opacity,
          sizeRatio:
            stroke.sizeRatio || 3 / Math.max(1, drawCanvas.clientWidth),
          sharpness: stroke.sharpness,
        };
      } else {
        setStatus("🪄 Converted to Rectangle");
        return {
          id: stroke.id || createId("shape"),
          kind: "shape",
          shape: "rectangle",
          start: { x: minX, y: minY },
          end: { x: maxX, y: maxY },
          color: stroke.color || "#ffffff",
          opacity: stroke.opacity,
          sizeRatio:
            stroke.sizeRatio || 3 / Math.max(1, drawCanvas.clientWidth),
          sharpness: stroke.sharpness,
        };
      }
    }

    return stroke;
  }

  // ============================================
  // 🗑️ CLEAR SLIDE FEATURE (INSIDE ERASER MENU)
  // ============================================
  function clearCurrentSlideContent() {
    clearTempSelection(false);
    const pageId = currentPageId();
    if (!pageId) return;

    const strokes = pageStrokes();
    if (strokes && strokes.length) {
      pushToHistory(currentPageId(), {
        type: "snapshot",
        before: clonePageObjectsFast(strokes),
        after: [],
      });
      redoHistory[pageId] = [];
      annotations[pageId] = [];
      strokesBaseValid = false;
      drawAnnotations();
      renderThumbnailsSoon();
      autoSaveLight("Clear slide");
      setStatus("🗑️ Slide cleared");
    } else {
      setStatus("Slide is already empty");
    }

    const popover = document.getElementById("eraserPopover");
    if (popover) popover.classList.add("hidden");
  }
  window.clearCurrentSlideContent = clearCurrentSlideContent;
  // Read-only view of the current slide's objects, bottom layer first.
  window.infiGetPageObjects = () =>
    pageStrokes().map((stroke) => {
      const b = getObjectBounds(stroke) || {};
      return {
        id: stroke.id,
        kind: stroke.kind || "pen",
        color: stroke.color,
        strokeColor: stroke.strokeColor,
        groupId: stroke.groupId || null,
        locked: !!stroke.locked,
        flipX: !!stroke.flipX,
        x: +(b.x ?? 0).toFixed(2),
        y: +(b.y ?? 0).toFixed(2),
        w: +(b.width ?? 0).toFixed(2),
        h: +(b.height ?? 0).toFixed(2),
      };
    });
  window.infiGetSelection = () => getSelectedObjects().map((o) => o.id);

  // ============================================
  // 🚪 ROBUST ALL-CLOSE-BUTTONS BINDER
  // ============================================
  function bindAllCloseButtonsGlobally() {
    const bindings = [
      {
        id: "sidebarCloseBtn",
        action: () => {
          setSidebarOpen(false);
          document.getElementById("rightSidebar")?.classList.remove("open");
        },
      },
      {
        id: "historyCloseBtn",
        action: () => {
          document.getElementById("historyPanel")?.classList.add("hidden");
        },
      },
      {
        id: "chromeCloseWin",
        action: () => {
          document
            .getElementById("chromeBrowserWidget")
            ?.classList.add("hidden");
        },
      },
      {
        id: "graphCloseWin",
        action: () => {
          document
            .getElementById("graphPlotterWidget")
            ?.classList.add("hidden");
        },
      },
    ];

    bindings.forEach(({ id, action }) => {
      const btn = document.getElementById(id);
      if (btn) {
        btn.onclick = (e) => {
          if (e) {
            e.preventDefault();
            e.stopPropagation();
          }
          action();
        };
        btn.onpointerdown = (e) => {
          if (e) {
            e.stopPropagation();
          }
        };
      }
    });
  }

  // Bind immediately and also when DOM is fully loaded
  bindAllCloseButtonsGlobally();
  setTimeout(bindAllCloseButtonsGlobally, 300);

  function pageStrokes(pageId = currentPageId()) {
    if (!annotations[pageId]) annotations[pageId] = [];
    return annotations[pageId];
  }

  function pageHistory(pageId = currentPageId()) {
    if (!annotationHistory[pageId]) annotationHistory[pageId] = [];
    return annotationHistory[pageId];
  }

  function pushToHistory(pageId, historyEntry) {
    const history = pageHistory(pageId);
    // Limit history size to prevent memory buildup
    const MAX_HISTORY_SIZE = 30;
    if (history.length >= MAX_HISTORY_SIZE) {
      history.shift(); // Remove oldest entry
    }
    history.push(historyEntry);
  }

  function pageRedo(pageId = currentPageId()) {
    if (!redoHistory[pageId]) redoHistory[pageId] = [];
    return redoHistory[pageId];
  }

  function safeClassName() {
    const name = classNameInput.value.trim();
    return name || "Untitled Class";
  }

  function isDrawTool(tool = currentTool) {
    return (
      tool === "pen" ||
      tool === "pencil" ||
      tool === "highlighter" ||
      tool === "aiShapePen" ||
      tool === "emoji"
    );
  }

  function refreshIcons(container = null) {
    if (!window.lucide) return;
    try {
      if (container) {
        window.lucide.createIcons({ root: container });
      } else {
        window.lucide.createIcons();
      }
    } catch (e) {}
  }

  function closePopovers(exceptId = "") {
    [
      "drawPopover",
      "shapePopover",
      "linePopover",
      "eraserPopover",
      "laserPopover",
    ].forEach((id) => {
      const popover = document.getElementById(id);
      if (popover && id !== exceptId) popover.classList.add("hidden");
    });
    if (exceptId !== "drawPopover") {
      const ringPanel = document.getElementById("pbColorRing");
      if (ringPanel) ringPanel.classList.add("hidden");
      document
        .getElementById("drawEyedropperBtn")
        ?.setAttribute("aria-expanded", "false");
    }
  }

  function injectSmartBoardLayoutStyles() {
    if (document.getElementById("infiPwSmartBoardStyle")) return;
    const style = document.createElement("style");
    style.id = "infiPwSmartBoardStyle";
    style.textContent = `
        /* 1. Force Slide Thumbnail Sidebar to ALWAYS open on the LEFT side */
        #rightSidebar,
        .right-sidebar {
          position: fixed !important;
          top: 0 !important;
          bottom: 0 !important;
          left: 0 !important;
          right: auto !important;
          transform: translate3d(-105%, 0, 0) !important;
          transition: transform 0.26s cubic-bezier(0.22, 1, 0.36, 1), opacity 0.2s ease !important;
          z-index: 9500 !important;
          border-right: 1px solid rgba(255, 255, 255, 0.14) !important;
          border-left: none !important;
        }
        #rightSidebar.open,
        .right-sidebar.open {
          transform: translate3d(0, 0, 0) !important;
          opacity: 1 !important;
          pointer-events: auto !important;
        }

        /* Hide any old floating right-edge sidebar tab if present */
        #sidebarToggleTop {
          left: 12px !important;
          right: auto !important;
        }

        /* Make bottom page number badge ("4 / 16") clearly clickable without stray pointer arrows */
        #pageBadge {
          cursor: pointer !important;
          user-select: none !important;
          pointer-events: auto !important;
          transition: transform 0.12s ease, box-shadow 0.12s ease !important;
        }
        #pageBadge:hover {
          transform: translateY(-1px);
          box-shadow: 0 4px 12px rgba(56, 189, 248, 0.35) !important;
        }
        #pageBadge:active {
          transform: scale(0.96);
        }
        .page-badge::after,
        .page-badge:after,
        .page-badge::before,
        .page-badge:before,
        #pageBadge::after,
        #pageBadge:after,
        #pageBadge::before,
        #pageBadge:before {
          display: none !important;
          content: none !important;
          width: 0 !important;
          height: 0 !important;
          border: none !important;
          clip-path: none !important;
        }

        /* 2. Force Object Edit Toolbar (#objectEditToolbar) to be Note 5 Sleek Horizontal Pill */
        #objectEditToolbar.object-editor {
          position: fixed !important;
          transform: none !important;
          translate: none !important;
          margin: 0 !important;
          display: flex !important;
          flex-direction: row !important;
          align-items: center !important;
          justify-content: center !important;
          gap: 6px !important;
          width: auto !important;
          min-width: auto !important;
          max-width: calc(100vw - 24px) !important;
          height: 46px !important;
          min-height: 46px !important;
          max-height: 46px !important;
          padding: 5px 8px !important;
          border-radius: 14px !important;
          background: #1e222d !important;
          backdrop-filter: none !important;
          -webkit-backdrop-filter: none !important;
          contain: none !important;
          border: 1.5px solid rgba(255, 255, 255, 0.16) !important;
          box-shadow: 0 12px 30px rgba(0, 0, 0, 0.65) !important;
          z-index: 2147482500 !important;
          pointer-events: auto !important;
          opacity: 1 !important;
          visibility: visible !important;
          overflow: visible !important;
          transition: left 0.18s cubic-bezier(0.2, 0, 0.2, 1),
                      top 0.18s cubic-bezier(0.2, 0, 0.2, 1),
                      opacity 0.15s ease,
                      visibility 0.15s ease !important;
        }
        #objectEditToolbar.object-editor:not(.open) {
          opacity: 0 !important;
          visibility: hidden !important;
          pointer-events: none !important;
          transform: none !important;
        }
        #objectEditToolbar .editor-drag-handle,
        #objectEditToolbar .editor-multi-indicator {
          display: none !important;
        }
        #objectEditToolbar .editor-divider {
          width: 1px !important;
          min-width: 1px !important;
          height: 24px !important;
          margin: 0 3px !important;
          background: rgba(255, 255, 255, 0.16) !important;
        }
        #objectEditToolbar .editor-icon-btn {
          width: 36px !important;
          height: 36px !important;
          min-width: 36px !important;
          min-height: 36px !important;
          padding: 0 !important;
          border-radius: 9px !important;
          color: #e2e8f0 !important;
          background: transparent !important;
          display: inline-flex !important;
          align-items: center !important;
          justify-content: center !important;
          cursor: pointer !important;
          touch-action: manipulation !important;
          border: 1px solid transparent !important;
          transition: background 0.12s ease, transform 0.12s ease, color 0.12s ease !important;
        }
        #objectEditToolbar .editor-icon-btn:hover,
        #objectEditToolbar .editor-icon-btn.active {
          background: rgba(56, 189, 248, 0.18) !important;
          color: #38bdf8 !important;
          transform: scale(1.08) !important;
        }
        #objectEditToolbar .editor-icon-btn.danger {
          color: #f87171 !important;
        }
        #objectEditToolbar .editor-icon-btn.danger:hover {
          background: rgba(239, 68, 68, 0.2) !important;
          color: #ef4444 !important;
        }
        #objectEditToolbar .editor-color-indicator {
          width: 20px !important;
          height: 20px !important;
          border-radius: 50% !important;
          box-shadow: 0 1px 4px rgba(0, 0, 0, 0.4) !important;
          border: 2px solid rgba(255, 255, 255, 0.85) !important;
        }
        /* Editor popovers (Fill / Border / Width / More) are positioned by JS
           (positionEditorPopover) as fixed cards anchored above or below the horizontal
           editor pill, with high z-index and touch-friendly controls. */
        .editor-popover {
          z-index: 2147482501 !important;
          touch-action: manipulation !important;
          background: #1e222d !important;
          border: 1.5px solid rgba(255, 255, 255, 0.16) !important;
          box-shadow: 0 14px 34px rgba(0, 0, 0, 0.65) !important;
          border-radius: 14px !important;
        }
        .editor-popover::after {
          content: "" !important;
          position: absolute !important;
          width: 0 !important;
          height: 0 !important;
          pointer-events: none !important;
        }
        .editor-popover.flip-up::after,
        .editor-popover:not(.flip-down)::after {
          bottom: -8px !important;
          top: auto !important;
          left: var(--arrow-x, 50%) !important;
          right: auto !important;
          transform: translateX(-50%) !important;
          border-left: 8px solid transparent !important;
          border-right: 8px solid transparent !important;
          border-top: 8px solid #1e222d !important;
          border-bottom: 0 !important;
        }
        .editor-popover.flip-down::after {
          top: -8px !important;
          bottom: auto !important;
          left: var(--arrow-x, 50%) !important;
          right: auto !important;
          transform: translateX(-50%) !important;
          border-left: 8px solid transparent !important;
          border-right: 8px solid transparent !important;
          border-bottom: 8px solid #1e222d !important;
          border-top: 0 !important;
        }
        .editor-swatch, .editor-btn {
          touch-action: manipulation !important;
        }
      `;
    document.head.appendChild(style);
  }
  injectSmartBoardLayoutStyles();

  function setSidebarOpen(open) {
    rightSidebar.style.left = "0px";
    rightSidebar.style.right = "auto";
    rightSidebar.classList.toggle("open", open);
    rightSidebar.setAttribute("aria-hidden", String(!open));
    rightSidebar.inert = !open;
    const sidebarToggle = document.getElementById("sidebarToggleTop");
    if (sidebarToggle) {
      sidebarToggle.setAttribute("aria-expanded", String(open));
      sidebarToggle.setAttribute(
        "aria-label",
        open ? "Slide navigator open" : "Open slide navigator",
      );
      sidebarToggle.title = open
        ? "Slide navigator open"
        : "Open slide navigator";
    }
    if (open) {
      if (!thumbList.childElementCount && pageItems.length) {
        renderThumbnails();
      } else {
        // Only render thumbnails whose renderedKey does not match current version (do NOT force-wipe cached thumbnails!)
        scheduleVisibleThumbnailRender(30, false);
      }
    }
    if (typeof scheduleBottomDockReset === "function")
      scheduleBottomDockReset();
  }

  window.setSidebarOpen = setSidebarOpen;
  setSidebarOpen(false);

  const DRAW_RING_BUTTON_HTML = `
      <button type="button" class="quick-color-btn pb-color-tile pb-ring-btn" id="drawEyedropperBtn" data-open-color-ring="1" title="Colour wheel" aria-label="Open colour wheel" aria-expanded="false">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m2 22 4-1 11-11-3-3L3 18l-1 4Z"></path><path d="m14 6 3 3"></path><path d="M17 3l4 4"></path></svg>
      </button>`;

  function ensureExpandedDrawColorPalette() {
    const container = document.getElementById("quickColors");
    if (!container) return;
    const wanted = DRAW_POPOVER_PALETTE.map((item) => item.color.toLowerCase()).join(",");
    if (container.dataset.palette === wanted) return;
    const existingTiles = Array.from(
      container.querySelectorAll("[data-quick-color]"),
    );
    const existingKey = existingTiles
      .map((el) => (el.dataset.quickColor || "").toLowerCase())
      .join(",");
    if (
      existingKey === wanted &&
      container.querySelector("#drawEyedropperBtn")
    ) {
      container.dataset.palette = wanted;
      setupEmojiTabInDrawPopover();
      return;
    }
    container.dataset.palette = wanted;
    container.innerHTML =
      DRAW_POPOVER_PALETTE.map(
        (item) => `
        <button type="button" class="quick-color-btn pb-color-tile" data-quick-color="${item.color}" title="${item.name}" aria-label="${item.name}" style="background:${item.color}"></button>
      `,
      ).join("") + DRAW_RING_BUTTON_HTML;
    container.querySelectorAll("[data-quick-color]").forEach((btn) => {
      btn.addEventListener("click", (e) => {
        e.stopPropagation();
        const chosen = btn.dataset.quickColor;
        if (!chosen) return;
        if (currentTool === "laser") {
          laserColor = chosen;
          syncDrawControls();
          return;
        }
        if (!drawToolSettings[activeDrawTool]) {
          drawToolSettings[activeDrawTool] = { ...defaultDrawToolSettings.pen };
        }
        drawToolSettings[activeDrawTool].color = chosen;
        syncDrawControls();
      });
    });

    // Injects the Emoji grid into #drawPopover alongside the tiles.
    setupEmojiTabInDrawPopover();
  }

  // Live progress fill updater for all sleek pill sliders in #drawPopover
  function updateSliderProgress(slider) {
    if (!slider) return;
    const min = Number(slider.min !== "" && slider.min != null ? slider.min : 0);
    const max = Number(slider.max !== "" && slider.max != null ? slider.max : 100);
    const val = Number(slider.value !== "" && slider.value != null ? slider.value : min);
    const range = max - min;
    const pct = range > 0 ? Math.max(0, Math.min(100, ((val - min) / range) * 100)) : 0;
    const isDrawSlider =
      slider.id === "sizeSlider" ||
      slider.id === "opacitySlider" ||
      slider.id === "laserTimeSlider" ||
      slider.classList.contains("pb-slider");
    const track = isDrawSlider ? "rgba(255, 255, 255, 0.12)" : "#2d2e32";
    const fill = isDrawSlider
      ? "#38bdf8 0%, #6366f1 " + pct + "%"
      : "#8ab4f8 0%, #8ab4f8 " + pct + "%";
    slider.style.setProperty(
      "background",
      "linear-gradient(to right, " +
        fill +
        ", " +
        track +
        " " +
        pct +
        "%, " +
        track +
        " 100%)",
      "important",
    );
  }

  function syncDrawHeaderColorDot(color, hidden) {
    const dot = document.getElementById("pbHeaderColorDot");
    if (!dot) return;
    if (hidden) {
      dot.style.display = "none";
      return;
    }
    const safeColor = color || "#ff0000";
    dot.style.display = "inline-block";
    dot.style.background = safeColor;
    const isDark = colorLuminance(safeColor) < 0.14;
    dot.style.borderColor = isDark
      ? "rgba(255, 255, 255, 0.48)"
      : "rgba(255, 255, 255, 0.22)";
    if (/^#[0-9a-f]{6}$/i.test(safeColor) && !isDark) {
      dot.style.boxShadow = "0 0 8px " + safeColor + "99";
    } else if (/^#[0-9a-f]{3}$/i.test(safeColor) && !isDark) {
      const exp =
        "#" +
        safeColor[1] +
        safeColor[1] +
        safeColor[2] +
        safeColor[2] +
        safeColor[3] +
        safeColor[3];
      dot.style.boxShadow = "0 0 8px " + exp + "99";
    } else {
      dot.style.boxShadow = "0 0 0 1px rgba(255, 255, 255, 0.14)";
    }
  }

  function updateAllDrawSliders() {
    const sliders = document.querySelectorAll(
      '#sizeSlider, #opacitySlider, #laserTimeSlider, #shapeSizeSlider, #shapeOpacitySlider, #eraserSizeSlider, .pb-slider, .tool-popover input[type="range"], .editor-popover input[type="range"]',
    );
    sliders.forEach((slider) => {
      updateSliderProgress(slider);
    });
  }

  function ensureDrawCustomColorInput() {
    let input = document.getElementById("drawCustomColorInput");
    if (!input) {
      const row = document.getElementById("drawLivePickerRow");
      if (row) {
        input = document.createElement("input");
        input.type = "color";
        input.id = "drawCustomColorInput";
        input.value = "#ff0000";
        input.setAttribute("aria-label", "Custom color picker");
        input.style.cssText =
          "position: absolute !important; opacity: 0 !important; width: 1px !important; height: 1px !important; pointer-events: auto !important; border: none !important; padding: 0 !important; margin: 0 !important; clip: rect(0, 0, 0, 0) !important; overflow: hidden !important;";
        row.appendChild(input);
      }
    }
    return input;
  }

  function handleCustomColorInput(hexColor) {
    if (!hexColor) return;
    const hex = hexColor.toUpperCase();
    if (currentTool === "laser") {
      laserColor = hex;
    } else {
      currentColor = hex;
      if (!drawToolSettings[activeDrawTool]) {
        drawToolSettings[activeDrawTool] = {
          ...(defaultDrawToolSettings[activeDrawTool] || defaultDrawToolSettings.pen),
        };
      }
      drawToolSettings[activeDrawTool].color = hex;
      try {
        localStorage.setItem(
          "infiboard:drawToolSettings",
          JSON.stringify(drawToolSettings),
        );
      } catch (e) {}
    }

    const liveSwatch = document.getElementById("drawLiveColorSwatch");
    if (liveSwatch) liveSwatch.style.background = hex;
    const liveLabel = document.getElementById("drawLiveColorLabel");
    if (liveLabel) liveLabel.textContent = hex;

    syncDrawControls();
    refreshDrawSizePreview();
  }

  let lastPickerOpenTime = 0;
  function openDrawCustomColorPicker(e) {
    if (e && typeof e.stopPropagation === "function") {
      e.stopPropagation();
    }
    const now = Date.now();
    if (now - lastPickerOpenTime < 150) return;
    lastPickerOpenTime = now;

    const colorInput =
      ensureDrawCustomColorInput() || document.getElementById("drawCustomColorInput");
    if (colorInput) {
      const activeColor =
        currentTool === "laser"
          ? laserColor
          : (drawToolSettings[activeDrawTool]?.color || currentColor || "#ff0000");
      if (
        activeColor &&
        activeColor.startsWith("#") &&
        (activeColor.length === 7 || activeColor.length === 4)
      ) {
        colorInput.value =
          activeColor.length === 4
            ? "#" +
              activeColor[1] +
              activeColor[1] +
              activeColor[2] +
              activeColor[2] +
              activeColor[3] +
              activeColor[3]
            : activeColor;
      }
      try {
        if (typeof colorInput.showPicker === "function") {
          colorInput.showPicker();
        } else {
          colorInput.click();
        }
      } catch (err) {
        try {
          colorInput.click();
        } catch (err2) {
          toggleDrawColorRing();
        }
      }
    } else {
      toggleDrawColorRing();
    }
  }

  function setupCustomColorPickerInteractions() {
    const colorInput = ensureDrawCustomColorInput();
    if (colorInput && colorInput.dataset?.wired !== "1") {
      if (colorInput.dataset) colorInput.dataset.wired = "1";
      colorInput.addEventListener("input", (e) => {
        handleCustomColorInput(e.target.value);
      });
      colorInput.addEventListener("change", (e) => {
        handleCustomColorInput(e.target.value);
      });
    }

    const pickerBtn = document.getElementById("drawCustomPickerBtn");
    if (pickerBtn && pickerBtn.dataset?.wired !== "1") {
      if (pickerBtn.dataset) pickerBtn.dataset.wired = "1";
      pickerBtn.addEventListener("click", openDrawCustomColorPicker);
    }

    const liveSwatch = document.getElementById("drawLiveColorSwatch");
    if (liveSwatch && liveSwatch.dataset?.wired !== "1") {
      if (liveSwatch.dataset) liveSwatch.dataset.wired = "1";
      liveSwatch.addEventListener("click", openDrawCustomColorPicker);
      liveSwatch.addEventListener("keydown", (e) => {
        if (e.key === "Enter" || e.key === " ") {
          openDrawCustomColorPicker(e);
        }
      });
    }
  }

  function syncDrawControls() {
    ensureExpandedDrawColorPalette();
    setupCustomColorPickerInteractions();
    const isLaser = currentTool === "laser";
    const pop = document.getElementById("drawPopover");

    if (isLaser) {
      if (pop) {
        pop.dataset.mode = "laser";
        pop.classList.remove("is-emoji-mode");
      }
      const title = document.getElementById("drawPopoverTitle");
      if (title) title.textContent = "Laser Pointer";

      document.querySelectorAll(".draw-mode-tab").forEach((tab) => {
        const isTabMatch = tab.dataset.drawTab === "laser";
        tab.classList.toggle("active", isTabMatch);
        tab.setAttribute("aria-selected", isTabMatch ? "true" : "false");
      });

      const sizeInput = document.getElementById("sizeSlider");
      if (sizeInput) sizeInput.value = laserSize;
      const sizeVal = document.getElementById("drawSizeValueText");
      if (sizeVal) sizeVal.textContent = laserSize + "px";

      const laserTimeInput = document.getElementById("laserTimeSlider");
      if (laserTimeInput) laserTimeInput.value = laserTime;
      const laserTimeVal = document.getElementById("drawLaserTimeValueText");
      if (laserTimeVal) laserTimeVal.textContent = laserTime + "ms";

      const opacityRow = document.getElementById("drawOpacityRow");
      if (opacityRow) {
        opacityRow.style.setProperty("display", "none", "important");
        opacityRow.classList.add("hidden");
      }
      const laserTimeRow = document.getElementById("drawLaserTimeRow");
      if (laserTimeRow) {
        laserTimeRow.style.setProperty("display", "flex", "important");
        laserTimeRow.classList.remove("hidden");
      }

      const liveSwatch = document.getElementById("drawLiveColorSwatch");
      if (liveSwatch) liveSwatch.style.background = laserColor;
      const liveLabel = document.getElementById("drawLiveColorLabel");
      if (liveLabel) liveLabel.textContent = laserColor.toUpperCase();

      const customColorInput = document.getElementById("drawCustomColorInput");
      if (customColorInput && laserColor) {
        try {
          if (laserColor.startsWith("#") && laserColor.length === 7) {
            customColorInput.value = laserColor;
          }
        } catch (e) {}
      }

      document.querySelectorAll("[data-brush]").forEach((btn) => {
        btn.classList.toggle("active", btn.dataset.brush === "laser");
      });
      document.querySelectorAll("[data-quick-color]").forEach((btn) => {
        btn.classList.toggle(
          "active",
          (btn.dataset.quickColor || "").toLowerCase() ===
            (laserColor || "").toLowerCase(),
        );
      });

      const quickColors = document.getElementById("quickColors");
      if (quickColors) {
        quickColors.style.setProperty("display", "grid", "important");
        quickColors.setAttribute("data-visible", "true");
      }
      const emojiGrid = document.getElementById("drawPopoverEmojiGrid");
      if (emojiGrid) {
        emojiGrid.style.setProperty("display", "none", "important");
        emojiGrid.setAttribute("data-visible", "false");
      }
      const emojiSlot = document.getElementById("drawPopoverEmojiSlot");
      if (emojiSlot) {
        emojiSlot.style.setProperty("display", "none", "important");
        emojiSlot.setAttribute("data-visible", "false");
      }
      const livePickerRow = document.getElementById("drawLivePickerRow");
      if (livePickerRow) {
        livePickerRow.style.setProperty("display", "flex", "important");
      }
      syncDrawHeaderColorDot(laserColor, false);
      refreshDrawSizePreview();
    } else {
      if (!drawToolSettings[activeDrawTool]) {
        drawToolSettings[activeDrawTool] = {
          ...(defaultDrawToolSettings[activeDrawTool] || {
            color: "#ff0000",
            size: 6,
            opacity: 1,
            sharpness: 1,
            brush: "round",
          }),
        };
      }
      const settings = drawToolSettings[activeDrawTool];
      if (!settings.brush || settings.brush === "wand") {
        settings.brush = defaultBrushForTool(activeDrawTool);
      }
      currentColor = settings.color;
      currentSize = settings.size;
      currentOpacity = settings.opacity ?? 1;
      currentSharpness = settings.sharpness;
      currentBrush = settings.brush;

      try {
        localStorage.setItem(
          "infiboard:drawToolSettings",
          JSON.stringify(drawToolSettings),
        );
        localStorage.setItem("infiboard:activeDrawTool", activeDrawTool);
      } catch (e) {}

      if (pop) {
        pop.dataset.mode = activeDrawTool;
        pop.classList.toggle("is-emoji-mode", activeDrawTool === "emoji");
      }

      document.querySelectorAll(".draw-mode-tab").forEach((tab) => {
        const isMatch =
          tab.dataset.drawTab === activeDrawTool ||
          (tab.dataset.drawTab === "pen" && (activeDrawTool === "pen" || activeDrawTool === "pencil"));
        tab.classList.toggle("active", isMatch);
        tab.setAttribute("aria-selected", isMatch ? "true" : "false");
      });

      const sizeInput = document.getElementById("sizeSlider");
      if (sizeInput) sizeInput.value = settings.size;
      const sizeVal = document.getElementById("drawSizeValueText");
      if (sizeVal) sizeVal.textContent = settings.size + "px";

      const opacityInput = document.getElementById("opacitySlider");
      if (opacityInput) opacityInput.value = Math.round((settings.opacity ?? 1) * 100);
      const opacityVal = document.getElementById("drawOpacityValueText");
      if (opacityVal) opacityVal.textContent = Math.round((settings.opacity ?? 1) * 100) + "%";

      const opacityRow = document.getElementById("drawOpacityRow");
      if (opacityRow) {
        const show = activeDrawTool !== "emoji";
        opacityRow.style.setProperty("display", show ? "flex" : "none", "important");
        opacityRow.classList.toggle("hidden", !show);
      }
      const laserTimeRow = document.getElementById("drawLaserTimeRow");
      if (laserTimeRow) {
        laserTimeRow.style.setProperty("display", "none", "important");
        laserTimeRow.classList.add("hidden");
      }

      const liveSwatch = document.getElementById("drawLiveColorSwatch");
      if (liveSwatch) liveSwatch.style.background = settings.color;
      const liveLabel = document.getElementById("drawLiveColorLabel");
      if (liveLabel) liveLabel.textContent = (settings.color || "#FF0000").toUpperCase();
      syncDrawHeaderColorDot(settings.color, activeDrawTool === "emoji");

      const customColorInput = document.getElementById("drawCustomColorInput");
      if (customColorInput && settings.color) {
        try {
          if (settings.color.startsWith("#") && settings.color.length === 7) {
            customColorInput.value = settings.color;
          }
        } catch (e) {}
      }

      document.querySelectorAll("[data-brush]").forEach((btn) => {
        const b = btn.dataset.brush;
        const isBrushMatch =
          b === currentBrush ||
          (b === "pen" && currentBrush === "round") ||
          (b === "round" && currentBrush === "pen");
        btn.classList.toggle(
          "active",
          isBrushMatch && DRAW_TRAY_TOOLS[b] === activeDrawTool,
        );
      });
      document.querySelectorAll("[data-quick-color]").forEach((btn) => {
        btn.classList.toggle(
          "active",
          (btn.dataset.quickColor || "").toLowerCase() ===
            (settings.color || "").toLowerCase(),
        );
      });

      const livePickerRow = document.getElementById("drawLivePickerRow");
      if (livePickerRow) {
        livePickerRow.style.setProperty("display", activeDrawTool === "emoji" ? "none" : "flex", "important");
      }

      if (typeof setupEmojiTabInDrawPopover === "function") {
        setupEmojiTabInDrawPopover();
      }
      refreshDrawPopoverHeader();
      refreshDrawSizePreview();
    }

    const tintColor = isLaser
      ? laserColor || "#ff0000"
      : activeDrawTool === "emoji"
        ? drawToolSettings.pen?.color || currentColor || "#ff0000"
        : drawToolSettings[activeDrawTool]?.color || currentColor || "#ff0000";
    syncDynamicBrushIcons(tintColor, true);
    updateAllDrawSliders();
    updateToolButtons();
    reanchorDrawPopover();
  }

  // Tab/brush switches change the panel's height, so an open studio popover
  // has to be re-measured against its toolbar button afterwards.
  function reanchorDrawPopover() {
    const pop = document.getElementById("drawPopover");
    if (!pop || pop.classList.contains("hidden")) return;
    if (typeof positionToolPopover !== "function") return;
    positionToolPopover(pop, pop._anchor || document.getElementById("penBtn"));
  }

  // ---- Custom HSV colour ring -------------------------------------------
  // The 15th palette cell opens this instead of the native <input type=color>
  // picker, so the studio never leaves its own window chrome.
  const RING_HUE_NAMES = [
    [0, "Red"],
    [10, "Vermilion"],
    [25, "Orange"],
    [38, "Amber"],
    [50, "Gold"],
    [65, "Yellow"],
    [85, "Lime"],
    [130, "Green"],
    [160, "Emerald"],
    [180, "Teal"],
    [195, "Cyan"],
    [210, "Sky"],
    [230, "Blue"],
    [255, "Indigo"],
    [275, "Violet"],
    [295, "Purple"],
    [315, "Fuchsia"],
    [335, "Pink"],
    [350, "Rose"],
  ];

  function clampUnit(value) {
    return Math.max(0, Math.min(1, value));
  }

  function hsvToHex(h, s, v) {
    const c = v * s;
    const x = c * (1 - Math.abs(((h / 60) % 2) - 1));
    const m = v - c;
    let rgb;
    if (h < 60) rgb = [c, x, 0];
    else if (h < 120) rgb = [x, c, 0];
    else if (h < 180) rgb = [0, c, x];
    else if (h < 240) rgb = [0, x, c];
    else if (h < 300) rgb = [x, 0, c];
    else rgb = [c, 0, x];
    return (
      "#" +
      rgb
        .map((ch) =>
          Math.round((ch + m) * 255)
            .toString(16)
            .padStart(2, "0"),
        )
        .join("")
    );
  }

  function hexToHsv(hex) {
    const clean = String(hex || "#000000").replace("#", "");
    if (clean.length !== 6) return { h: 0, s: 0, v: 1 };
    const r = parseInt(clean.slice(0, 2), 16) / 255;
    const g = parseInt(clean.slice(2, 4), 16) / 255;
    const b = parseInt(clean.slice(4, 6), 16) / 255;
    const max = Math.max(r, g, b);
    const min = Math.min(r, g, b);
    const delta = max - min;
    let h = 0;
    if (delta) {
      if (max === r) h = 60 * (((g - b) / delta) % 6);
      else if (max === g) h = 60 * ((b - r) / delta + 2);
      else h = 60 * ((r - g) / delta + 4);
    }
    if (h < 0) h += 360;
    return { h, s: max ? delta / max : 0, v: max };
  }

  function ringColorName(h, s, v) {
    if (v < 0.18) return "Black";
    if (s < 0.12) {
      if (v > 0.92) return "White";
      return v > 0.6 ? "Silver" : "Slate";
    }
    let name = RING_HUE_NAMES[0][1];
    let best = Infinity;
    for (const [hue, label] of RING_HUE_NAMES) {
      const diff = Math.min(Math.abs(h - hue), 360 - Math.abs(h - hue));
      if (diff < best) {
        best = diff;
        name = label;
      }
    }
    if (v < 0.45) return "Dark " + name.toLowerCase();
    if (s < 0.4) return "Pale " + name.toLowerCase();
    return name;
  }

  const drawColorRing = { h: 0, s: 0, v: 1, raf: 0 };

  function paintDrawColorRing() {
    const dial = document.getElementById("pbRingDial");
    const knob = document.getElementById("pbRingKnob");
    const badge = document.getElementById("pbColorName");
    const swatch = document.getElementById("pbRingSwatch");
    if (!dial || !knob || !badge) return;
    const radius = 0.53 + 0.47 * clampUnit(drawColorRing.s);
    const angle = (drawColorRing.h * Math.PI) / 180;
    const left = 50 + Math.sin(angle) * radius * 50;
    const top = 50 - Math.cos(angle) * radius * 50;
    knob.style.left = left.toFixed(2) + "%";
    knob.style.top = top.toFixed(2) + "%";
    badge.style.left = left.toFixed(2) + "%";
    badge.style.top = top.toFixed(2) + "%";
    const hex = hsvToHex(drawColorRing.h, drawColorRing.s, drawColorRing.v);
    knob.style.background = hex;
    badge.textContent = ringColorName(
      drawColorRing.h,
      drawColorRing.s,
      drawColorRing.v,
    );
    badge.dataset.hex = hex;
    if (swatch) swatch.style.background = hex;
    return hex;
  }

  // Dragging writes straight into the live tool colour; the localStorage +
  // control sync only happens once the pointer is released.
  function applyDrawColorRingColor(commit) {
    const hex = paintDrawColorRing();
    if (!hex) return;
    if (currentTool === "laser") {
      laserColor = hex;
      const liveSwatch = document.getElementById("drawLiveColorSwatch");
      if (liveSwatch) liveSwatch.style.background = hex;
      const liveLabel = document.getElementById("drawLiveColorLabel");
      if (liveLabel) liveLabel.textContent = hex.toUpperCase();
      syncDrawHeaderColorDot(hex, false);
      syncDynamicBrushIcons(hex, commit);
      if (commit) syncDrawControls();
      return;
    }
    if (!drawToolSettings[activeDrawTool]) {
      drawToolSettings[activeDrawTool] = { ...defaultDrawToolSettings.pen };
    }
    drawToolSettings[activeDrawTool].color = hex;
    currentColor = hex;
    syncDrawHeaderColorDot(hex, activeDrawTool === "emoji");
    if (activeDrawTool !== "emoji") {
      syncDynamicBrushIcons(hex, commit);
    }
    if (commit) syncDrawControls();
  }

  function queueDrawColorRingUpdate(event) {
    const dial = document.getElementById("pbRingDial");
    if (!dial) return;
    const rect = dial.getBoundingClientRect();
    const cx = rect.left + rect.width / 2;
    const cy = rect.top + rect.height / 2;
    const dx = event.clientX - cx;
    const dy = event.clientY - cy;
    const outer = rect.width / 2;
    const dist = Math.min(outer, Math.hypot(dx, dy));
    let hue = (Math.atan2(dx, -dy) * 180) / Math.PI;
    if (hue < 0) hue += 360;
    drawColorRing.h = hue;
    drawColorRing.s = clampUnit((dist - outer * 0.53) / (outer * 0.47));
    if (drawColorRing.raf) return;
    drawColorRing.raf = requestAnimationFrame(() => {
      drawColorRing.raf = 0;
      applyDrawColorRingColor(false);
    });
  }

  function setupDrawColorRingInteractions() {
    const dial = document.getElementById("pbRingDial");
    if (!dial || dial.dataset.ringWired === "1") return;
    dial.dataset.ringWired = "1";
    let ringDragging = false;
    dial.addEventListener("pointerdown", (e) => {
      e.preventDefault();
      e.stopPropagation();
      ringDragging = true;
      try {
        dial.setPointerCapture(e.pointerId);
      } catch {}
      queueDrawColorRingUpdate(e);
    });
    dial.addEventListener("pointermove", (e) => {
      if (ringDragging || dial.hasPointerCapture(e.pointerId))
        queueDrawColorRingUpdate(e);
    });
    const finish = (e) => {
      if (!ringDragging && !dial.hasPointerCapture(e.pointerId)) return;
      ringDragging = false;
      try {
        dial.releasePointerCapture(e.pointerId);
      } catch {}
      applyDrawColorRingColor(true);
    };
    dial.addEventListener("pointerup", finish);
    dial.addEventListener("pointercancel", finish);

    const valueInput = document.getElementById("pbRingValue");
    if (valueInput) {
      valueInput.oninput = (e) => {
        drawColorRing.v = Number(e.target.value) / 100;
        applyDrawColorRingColor(false);
      };
      valueInput.onchange = () => applyDrawColorRingColor(true);
    }

    const pickBtn = document.getElementById("pbRingPickBtn");
    if (pickBtn) {
      pickBtn.addEventListener("click", async (e) => {
        e.stopPropagation();
        if (!window.EyeDropper) {
          setStatus("Screen picker not supported here");
          return;
        }
        try {
          const result = await new window.EyeDropper().open();
          if (!result || !result.sRGBHex) return;
          const hsv = hexToHsv(result.sRGBHex);
          drawColorRing.h = hsv.h;
          drawColorRing.s = hsv.s;
          drawColorRing.v = Math.max(0.12, hsv.v);
          if (valueInput) valueInput.value = Math.round(drawColorRing.v * 100);
          applyDrawColorRingColor(true);
          setStatus("Picked colour " + result.sRGBHex);
        } catch (err) {
          /* cancelled */
        }
      });
    }
  }

  function toggleDrawColorRing(btn) {
    const panel = document.getElementById("pbColorRing");
    if (!panel) return;
    const triggerBtn = btn || document.getElementById("drawEyedropperBtn");
    const willOpen = panel.classList.contains("hidden");
    setupDrawColorRingInteractions();
    panel.classList.toggle("hidden", !willOpen);
    if (triggerBtn)
      triggerBtn.setAttribute("aria-expanded", willOpen ? "true" : "false");
    if (!willOpen) return;

    // Reset any prior inline edge-clamping before measuring the default CSS anchor.
    panel.style.removeProperty("left");
    panel.style.removeProperty("right");
    panel.style.removeProperty("top");
    panel.style.removeProperty("bottom");
    panel.style.removeProperty("transform");

    // Viewport-aware positioning so the ring never clips off either side or the top.
    try {
      const rect = panel.getBoundingClientRect();
      if (rect.left < 8) {
        panel.style.setProperty("right", "auto", "important");
        panel.style.setProperty("left", "calc(100% + 10px)", "important");
        const newRect = panel.getBoundingClientRect();
        if (newRect.right > window.innerWidth - 8) {
          panel.style.setProperty("left", "50%", "important");
          panel.style.setProperty("right", "auto", "important");
          panel.style.setProperty("bottom", "calc(100% + 10px)", "important");
          panel.style.setProperty("top", "auto", "important");
          panel.style.setProperty("transform", "translateX(-50%)", "important");
        }
      } else if (rect.right > window.innerWidth - 8) {
        panel.style.setProperty("left", "auto", "important");
        panel.style.setProperty("right", "calc(100% + 10px)", "important");
        const newRect = panel.getBoundingClientRect();
        if (newRect.left < 8) {
          panel.style.setProperty("left", "50%", "important");
          panel.style.setProperty("right", "auto", "important");
          panel.style.setProperty("bottom", "calc(100% + 10px)", "important");
          panel.style.setProperty("top", "auto", "important");
          panel.style.setProperty("transform", "translateX(-50%)", "important");
        }
      }
      if (panel.getBoundingClientRect().top < 8) {
        panel.style.setProperty("top", "0", "important");
        panel.style.setProperty("bottom", "auto", "important");
      }
    } catch (e) {}

    const baseColor =
      currentTool === "laser"
        ? laserColor
        : (drawToolSettings[activeDrawTool]?.color || "#ff0000");
    const hsv = hexToHsv(baseColor);
    drawColorRing.h = hsv.h;
    drawColorRing.s = hsv.s;
    drawColorRing.v = Math.max(0.12, hsv.v || 1);
    const valueInput = document.getElementById("pbRingValue");
    if (valueInput) valueInput.value = Math.round(drawColorRing.v * 100);
    paintDrawColorRing();
    reanchorDrawPopover();
  }

  function updateToolButtons() {
    document
      .querySelectorAll(".tool-icon-btn")
      .forEach((btn) => btn.classList.remove("active"));
    if (isDrawTool() || currentTool === "laser")
      document.getElementById("penBtn")?.classList.add("active");
    if (currentTool === "eraser")
      document.getElementById("eraserBtn")?.classList.add("active");
    if (currentTool === "select")
      document.getElementById("selectBtn")?.classList.add("active");
    document
      .getElementById("drawPopoverLassoBtn")
      ?.classList.toggle("active", currentTool === "select");
    if (
      currentTool === "shape" ||
      currentTool === "line" ||
      currentTool === "compass"
    ) {
      document.getElementById("shapesBtn")?.classList.add("active");
    }
    if (currentTool === "laser")
      document.getElementById("laserBtn")?.classList.add("active");
    if (appEl)
      appEl.classList.toggle("tool-select-active", currentTool === "select");
    if (typeof syncMediaOverlays === "function") syncMediaOverlays();
  }

  /**
   * Central cleanup: call whenever leaving Select mode or resetting selection.
   * Clears all selection state, closes editor, redraws canvas.
   */
  function cleanupSelectState() {
    selectionPath = null;
    selectionTransform = null;
    selectedObjectIds = [];
    discardAllInkEntries();
    closeObjectEditor();
    drawAnnotations();
  }

  function upgradeShapePopoverWithIconTabs() {
    // Unify 2D Shapes, 3D Shapes and Lines under #shapesBtn.
    const lineBtnEl = document.getElementById("lineBtn");
    if (lineBtnEl) lineBtnEl.style.display = "none";
    const linePopoverEl = document.getElementById("linePopover");
    if (linePopoverEl) linePopoverEl.classList.add("hidden");

    const popover = document.getElementById("shapePopover");
    if (!popover || popover.dataset.iconTabsUpgraded === "1") return;
    popover.dataset.iconTabsUpgraded = "1";

    if (!document.getElementById("infiShapeIconGridStyle")) {
      const st = document.createElement("style");
      st.id = "infiShapeIconGridStyle";
      st.textContent = `
          #shapePopover .infi-shape-tabs {
            display: grid;
            grid-template-columns: repeat(3, 1fr);
            gap: 4px;
            background: #1e293b;
            padding: 4px;
            border-radius: 12px;
            border: 1px solid rgba(255, 255, 255, 0.1);
            margin-bottom: 10px;
          }
          #shapePopover .infi-shape-tab-btn {
            height: 32px;
            border-radius: 9px;
            border: none;
            background: transparent;
            color: #94a3b8;
            font-size: 11.5px;
            font-weight: 800;
            cursor: pointer;
            transition: all 0.15s ease;
          }
          #shapePopover .infi-shape-tab-btn.active {
            background: rgba(56, 189, 248, 0.2);
            border: 1.5px solid #38bdf8;
            color: #38bdf8;
            box-shadow: none;
          }
          #shapePopover .infi-icon-only-grid {
            display: grid;
            grid-template-columns: repeat(4, minmax(0, 1fr));
            gap: 8px;
            margin-top: 8px;
            max-height: 230px;
            overflow-y: auto;
            padding: 4px;
            background: #1e293b;
            border: 1px solid rgba(255, 255, 255, 0.1);
            border-radius: 14px;
          }
          #shapePopover .infi-icon-shape-btn {
            height: 46px;
            border-radius: 12px;
            background: rgba(255, 255, 255, 0.06);
            border: 1px solid rgba(255, 255, 255, 0.12);
            color: #ffffff;
            display: flex;
            align-items: center;
            justify-content: center;
            cursor: pointer;
            padding: 0;
            transition: transform 0.12s ease, background 0.12s ease, border-color 0.12s ease;
          }
          #shapePopover .infi-icon-shape-btn:hover {
            background: rgba(255, 255, 255, 0.12);
            border-color: rgba(255, 255, 255, 0.25);
            transform: translateY(-1px);
          }
          #shapePopover .infi-icon-shape-btn.active {
            background: rgba(56, 189, 248, 0.2);
            border: 1.5px solid #38bdf8;
            color: #38bdf8;
            box-shadow: 0 0 10px rgba(56, 189, 248, 0.3);
          }
          #shapePopover .infi-icon-shape-btn svg {
            width: 26px;
            height: 26px;
            stroke: currentColor;
            fill: none;
            stroke-width: 2;
            stroke-linecap: round;
            stroke-linejoin: round;
          }
        `;
      document.head.appendChild(st);
    }

    const shapes2D = [
      {
        id: "rectangle",
        title: "Rectangle",
        svg: '<rect x="3" y="6" width="18" height="12" rx="1.5"/>',
      },
      {
        id: "roundedRect",
        title: "Rounded Rectangle",
        svg: '<rect x="3" y="6" width="18" height="12" rx="4.5"/>',
      },
      {
        id: "square",
        title: "Square",
        svg: '<rect x="5" y="5" width="14" height="14" rx="1.5"/>',
      },
      { id: "circle", title: "Circle", svg: '<circle cx="12" cy="12" r="8"/>' },
      {
        id: "ellipse",
        title: "Ellipse / Oval",
        svg: '<ellipse cx="12" cy="12" rx="9" ry="5.5"/>',
      },
      {
        id: "triangle",
        title: "Equilateral Triangle",
        svg: '<polygon points="12,4 21,19 3,19"/>',
      },
      {
        id: "rightTriangle",
        title: "Right Triangle",
        svg: '<polygon points="4,4 20,19 4,19"/>',
      },
      {
        id: "diamond",
        title: "Diamond / Rhombus",
        svg: '<polygon points="12,3 21,12 12,21 3,12"/>',
      },
      {
        id: "parallelogram",
        title: "Parallelogram",
        svg: '<polygon points="7,6 21,6 17,18 3,18"/>',
      },
      {
        id: "trapezoid",
        title: "Trapezoid",
        svg: '<polygon points="7,6 17,6 21,18 3,18"/>',
      },
      {
        id: "pentagon",
        title: "Pentagon",
        svg: '<polygon points="12,3 21,9.5 17.5,20 6.5,20 3,9.5"/>',
      },
      {
        id: "hexagon",
        title: "Hexagon",
        svg: '<polygon points="12,3 20,7.5 20,16.5 12,21 4,16.5 4,7.5"/>',
      },
      {
        id: "octagon",
        title: "Octagon",
        svg: '<polygon points="8.5,3 15.5,3 21,8.5 21,15.5 15.5,21 8.5,21 3,15.5 3,8.5"/>',
      },
      {
        id: "star",
        title: "Star",
        svg: '<polygon points="12,2.5 14.9,8.8 21.8,9.5 16.5,14 18.2,20.8 12,17.2 5.8,20.8 7.5,14 2.2,9.5 9.1,8.8"/>',
      },
      {
        id: "heart",
        title: "Heart",
        svg: '<path d="M12 20s-7-4.5-7-10a4 4 0 0 1 7-2.5A4 4 0 0 1 19 10c0 5.5-7 10-7 10z"/>',
      },
      {
        id: "cross",
        title: "Cross / Plus",
        svg: '<polygon points="9,3 15,3 15,9 21,9 21,15 15,15 15,21 9,21 9,15 3,15 3,9 9,9"/>',
      },
    ];

    const shapes3D = [
      {
        id: "cube",
        title: "Cube",
        svg: '<rect x="3" y="8" width="11" height="11"/><rect x="9" y="3" width="11" height="11"/><line x1="3" y1="8" x2="9" y2="3"/><line x1="14" y1="8" x2="20" y2="3"/><line x1="14" y1="19" x2="20" y2="14"/>',
      },
      {
        id: "cuboid",
        title: "Cuboid",
        svg: '<rect x="2" y="9" width="13" height="9"/><rect x="8" y="5" width="13" height="9"/><line x1="2" y1="9" x2="8" y2="5"/><line x1="15" y1="9" x2="21" y2="5"/><line x1="15" y1="18" x2="21" y2="14"/>',
      },
      {
        id: "sphere",
        title: "Sphere",
        svg: '<circle cx="12" cy="12" r="8.5"/><ellipse cx="12" cy="12" rx="8.5" ry="3.2"/><ellipse cx="12" cy="12" rx="3.2" ry="8.5"/>',
      },
      {
        id: "hemisphere",
        title: "Hemisphere",
        svg: '<path d="M4 15 A8 8 0 0 1 20 15"/><ellipse cx="12" cy="15" rx="8" ry="3"/>',
      },
      {
        id: "cylinder",
        title: "Cylinder",
        svg: '<ellipse cx="12" cy="6" rx="7" ry="2.8"/><ellipse cx="12" cy="18" rx="7" ry="2.8"/><line x1="5" y1="6" x2="5" y2="18"/><line x1="19" y1="6" x2="19" y2="18"/>',
      },
      {
        id: "cone",
        title: "Cone",
        svg: '<ellipse cx="12" cy="18" rx="7" ry="2.8"/><line x1="5" y1="18" x2="12" y2="4"/><line x1="19" y1="18" x2="12" y2="4"/>',
      },
      {
        id: "frustum",
        title: "Frustum",
        svg: '<ellipse cx="12" cy="6" rx="4" ry="1.8"/><ellipse cx="12" cy="18" rx="7.5" ry="2.8"/><line x1="8" y1="6" x2="4.5" y2="18"/><line x1="16" y1="6" x2="19.5" y2="18"/>',
      },
      {
        id: "pyramid",
        title: "Square Pyramid",
        svg: '<polygon points="12,3 3,17 13,21 21,15"/><line x1="12" y1="3" x2="13" y2="21"/>',
      },
      {
        id: "tetrahedron",
        title: "Tetrahedron",
        svg: '<polygon points="12,3 3,18 21,18"/><line x1="12" y1="3" x2="13" y2="21"/><line x1="3" y1="18" x2="13" y2="21"/><line x1="21" y1="18" x2="13" y2="21"/>',
      },
      {
        id: "prism",
        title: "Triangular Prism",
        svg: '<polygon points="8,7 3,19 14,19"/><polygon points="15,4 10,16 21,16"/><line x1="8" y1="7" x2="15" y2="4"/><line x1="14" y1="19" x2="21" y2="16"/>',
      },
      {
        id: "hexPrism",
        title: "Hexagonal Prism",
        svg: '<polygon points="12,2.5 19,5.5 19,15.5 12,19.5 5,15.5 5,5.5"/><polyline points="5,5.5 12,9 19,5.5"/><line x1="12" y1="9" x2="12" y2="19.5"/>',
      },
      {
        id: "octahedron",
        title: "Octahedron",
        svg: '<polygon points="12,2 21,12 12,22 3,12"/><polyline points="3,12 12,14.5 21,12"/><line x1="12" y1="2" x2="12" y2="22"/>',
      },
    ];

    const lineTypes = [
      {
        id: "straight",
        title: "Straight Line",
        svg: '<line x1="4" y1="20" x2="20" y2="4"/>',
      },
      {
        id: "arrow",
        title: "Arrow Line",
        svg: '<line x1="4" y1="20" x2="20" y2="4"/><polyline points="11,4 20,4 20,13"/>',
      },
      {
        id: "double-arrow",
        title: "Double Arrow Line",
        svg: '<line x1="4" y1="20" x2="20" y2="4"/><polyline points="12,4 20,4 20,12"/><polyline points="4,12 4,20 12,20"/>',
      },
      {
        id: "dotted",
        title: "Dotted Line",
        svg: '<line x1="4" y1="20" x2="20" y2="4" stroke-dasharray="1 4.2"/>',
      },
      {
        id: "dotted-arrow",
        title: "Dotted Arrow Line",
        svg: '<line x1="4" y1="20" x2="19" y2="5" stroke-dasharray="1 4.2"/><polyline points="11,4 20,4 20,13"/>',
      },
      {
        id: "dotted-double-arrow",
        title: "Dotted Double Arrow Line",
        svg: '<line x1="5" y1="19" x2="19" y2="5" stroke-dasharray="1 4.2"/><polyline points="12,4 20,4 20,12"/><polyline points="4,12 4,20 12,20"/>',
      },
      {
        id: "dashed",
        title: "Dashed Line",
        svg: '<line x1="4" y1="20" x2="20" y2="4" stroke-dasharray="4 3"/>',
      },
      {
        id: "dashed-arrow",
        title: "Dashed Arrow Line",
        svg: '<line x1="4" y1="20" x2="19" y2="5" stroke-dasharray="4 3"/><polyline points="11,4 20,4 20,13"/>',
      },
      {
        id: "dashed-double-arrow",
        title: "Dashed Double Arrow",
        svg: '<line x1="5" y1="19" x2="19" y2="5" stroke-dasharray="4 3"/><polyline points="12,4 20,4 20,12"/><polyline points="4,12 4,20 12,20"/>',
      },
      {
        id: "connector",
        title: "Curved Line",
        svg: '<path d="M4 19 C 12 19, 12 5, 20 5"/>',
      },
      {
        id: "curved-arrow",
        title: "Curved Arrow",
        svg: '<path d="M4 19 C 11 19, 11 6, 19 6"/><polyline points="14,3 20,6 14,10"/>',
      },
      {
        id: "elbow",
        title: "Step / Elbow Line",
        svg: '<polyline points="4,19 12,19 12,5 20,5"/>',
      },
      {
        id: "dimension",
        title: "Dimension / Measure Line",
        svg: '<line x1="4" y1="12" x2="20" y2="12"/><line x1="4" y1="7" x2="4" y2="17"/><line x1="20" y1="7" x2="20" y2="17"/>',
      },
    ];

    // Drop the legacy 2-tab bar and the text-label shape grids.
    popover
      .querySelectorAll(
        ".popover-tabs, #shape2dPanel, #shape3dPanel, .expanded-shape-grid, .option-grid, [data-shape-tab], [data-shape], [data-unified-line]",
      )
      .forEach((el) => el.remove());

    const tabsHeader = document.createElement("div");
    tabsHeader.className = "infi-shape-tabs";
    tabsHeader.innerHTML = `
        <button type="button" class="infi-shape-tab-btn active" data-infi-shape-tab="2d">2D Shapes</button>
        <button type="button" class="infi-shape-tab-btn" data-infi-shape-tab="3d">3D Shapes</button>
        <button type="button" class="infi-shape-tab-btn" data-infi-shape-tab="lines">Lines</button>
      `;
    popover.prepend(tabsHeader);

    const gridsContainer = document.createElement("div");
    gridsContainer.id = "infiShapeIconGridsWrap";
    gridsContainer.innerHTML = `
        <div class="infi-icon-only-grid" data-shape-panel="2d">
          ${shapes2D
            .map(
              (s) => `
            <button type="button" class="infi-icon-shape-btn ${currentTool === "shape" && activeShapeType === s.id ? "active" : ""}" data-pick-shape="${s.id}" title="${s.title}" aria-label="${s.title}">
              <svg viewBox="0 0 24 24">${s.svg}</svg>
            </button>
          `,
            )
            .join("")}
        </div>
        <div class="infi-icon-only-grid" data-shape-panel="3d" style="display:none;">
          ${shapes3D
            .map(
              (s) => `
            <button type="button" class="infi-icon-shape-btn ${currentTool === "shape" && activeShapeType === s.id ? "active" : ""}" data-pick-shape="${s.id}" title="${s.title}" aria-label="${s.title}">
              <svg viewBox="0 0 24 24">${s.svg}</svg>
            </button>
          `,
            )
            .join("")}
        </div>
        <div class="infi-icon-only-grid" data-shape-panel="lines" style="display:none;">
          ${lineTypes
            .map(
              (l) => `
            <button type="button" class="infi-icon-shape-btn ${currentTool === "line" && activeLineStyle === l.id ? "active" : ""}" data-pick-line="${l.id}" title="${l.title}" aria-label="${l.title}">
              <svg viewBox="0 0 24 24">${l.svg}</svg>
            </button>
          `,
            )
            .join("")}
        </div>
      `;
    popover.appendChild(gridsContainer);

    tabsHeader.querySelectorAll("[data-infi-shape-tab]").forEach((tabBtn) => {
      tabBtn.addEventListener("click", (e) => {
        e.stopPropagation();
        const targetTab = tabBtn.dataset.infiShapeTab;
        tabsHeader
          .querySelectorAll("[data-infi-shape-tab]")
          .forEach((b) => b.classList.toggle("active", b === tabBtn));
        gridsContainer
          .querySelectorAll("[data-shape-panel]")
          .forEach((panel) => {
            panel.style.display =
              panel.dataset.shapePanel === targetTab ? "grid" : "none";
          });
      });
    });

    const clearActiveIcons = () => {
      gridsContainer
        .querySelectorAll(".infi-icon-shape-btn")
        .forEach((b) => b.classList.remove("active"));
    };

    gridsContainer.querySelectorAll("[data-pick-shape]").forEach((btn) => {
      btn.addEventListener("click", (e) => {
        e.stopPropagation();
        activeShapeType = btn.dataset.pickShape;
        clearActiveIcons();
        btn.classList.add("active");
        setTool("shape");
        setStatus("Shape: " + (btn.title || activeShapeType));
        closePopovers();
      });
    });

    gridsContainer.querySelectorAll("[data-pick-line]").forEach((btn) => {
      btn.addEventListener("click", (e) => {
        e.stopPropagation();
        activeLineStyle = btn.dataset.pickLine;
        lineSettings.color = shapeSettings.color;
        lineSettings.size = shapeSettings.size;
        lineSettings.opacity = shapeSettings.opacity;
        clearActiveIcons();
        btn.classList.add("active");
        setTool("line");
        setStatus("Line: " + (btn.title || activeLineStyle));
        closePopovers();
      });
    });

    // Sync shapeColor / shapeSize / shapeOpacity inputs to also update lineSettings
    const shapeColorInput = document.getElementById("shapeColorPicker");
    if (shapeColorInput) {
      shapeColorInput.addEventListener("input", (e) => {
        shapeSettings.color = e.target.value;
        lineSettings.color = e.target.value;
      });
    }
    const shapeSizeInput = document.getElementById("shapeSizeSlider");
    if (shapeSizeInput) {
      shapeSizeInput.addEventListener("input", (e) => {
        shapeSettings.size = Number(e.target.value) || 4;
        lineSettings.size = shapeSettings.size;
      });
    }

    // Sync lineSettings.opacity back to shapeSettings.opacity so the unified
    // stroke width/opacity row in #shapePopover always reflects lines too.
    const shapeOpacityInput = document.getElementById("shapeOpacitySlider");
    if (shapeOpacityInput) {
      shapeOpacityInput.addEventListener("input", (e) => {
        shapeSettings.opacity = Math.max(
          0.1,
          Math.min(1, Number(e.target.value) / 100),
        );
        lineSettings.opacity = shapeSettings.opacity;
      });
    }
    refreshIcons(popover);
  }

  /**
   * Update drawCanvas cursor for the current tool.
   */
  function updateCanvasCursor(tool) {
    const t = tool || currentTool;
    if (t === "eraser") {
      drawCanvas.style.cursor = "cell";
    } else if (t === "select") {
      drawCanvas.style.cursor = "default";
    } else if (t === "text") {
      drawCanvas.style.cursor = "text";
    } else if (t === "laser") {
      drawCanvas.style.cursor = "crosshair";
    } else {
      drawCanvas.style.cursor = "crosshair";
    }
  }

  /**
   * Central tool-setter â€” always use this instead of setting currentTool directly.
   * Handles all cleanup, cursor update, and UI state.
   */
  // Keep lineSettings.opacity in sync with shapeSettings.opacity after every
  // tool change so the unified stroke opacity slider in #shapePopover stays
  // accurate for lines too.
  const _origSetTool = setTool;
  setTool = function (toolName) {
    const result = _origSetTool.call(this, toolName);
    lineSettings.opacity = shapeSettings.opacity;
    return result;
  };

  /* ============================================
       1. SMART SHAPE AUTO-SMOOTH (INK TO VECTOR SHAPE)
       ============================================ */
  // Disabled by default: handwriting must never be reinterpreted as geometry.
  // Shape snapping lives exclusively in the "Shape Pen" (aiShapePen) tool.
  let autoShapeSmoothEnabled = false;

  function tryAutoSmoothStroke(stroke) {
    if (
      !autoShapeSmoothEnabled ||
      !stroke ||
      !stroke.points ||
      stroke.points.length < 8
    )
      return false;
    if (stroke.kind && stroke.kind !== "pen") return false;

    const pts = stroke.points;
    const n = pts.length;
    const start = pts[0];
    const end = pts[n - 1];

    // Distance start to end
    const dStartEnd = Math.hypot(end.x - start.x, end.y - start.y);
    let totalLength = 0;
    let minX = Infinity,
      maxX = -Infinity,
      minY = Infinity,
      maxY = -Infinity;

    for (let i = 0; i < n; i++) {
      minX = Math.min(minX, pts[i].x);
      maxX = Math.max(maxX, pts[i].x);
      minY = Math.min(minY, pts[i].y);
      maxY = Math.max(maxY, pts[i].y);
      if (i > 0)
        totalLength += Math.hypot(
          pts[i].x - pts[i - 1].x,
          pts[i].y - pts[i - 1].y,
        );
    }

    const boundingW = maxX - minX;
    const boundingH = maxY - minY;
    const boundingDiagonal = Math.hypot(boundingW, boundingH);

    if (boundingDiagonal < 0.03) return false; // Too small

    // Check 1: Straight Line or Arrow
    if (dStartEnd / Math.max(0.001, totalLength) > 0.88) {
      // Linear path
      stroke.kind = "shape";
      stroke.shape = "line";
      stroke.start = { x: start.x, y: start.y };
      stroke.end = { x: end.x, y: end.y };
      delete stroke.points;
      return true;
    }

    // Check 2: Closed loop shapes (Circle, Rectangle, Triangle)
    const isClosed = dStartEnd / Math.max(0.001, boundingDiagonal) < 0.35;

    if (isClosed) {
      // Approximate area and perimeter
      let area = 0;
      for (let i = 0; i < n; i++) {
        const p1 = pts[i];
        const p2 = pts[(i + 1) % n];
        area += p1.x * p2.y - p2.x * p1.y;
      }
      area = Math.abs(area) / 2;
      const circularity =
        (4 * Math.PI * area) / Math.max(0.0001, totalLength * totalLength);
      const aspectRatio =
        Math.min(boundingW, boundingH) /
        Math.max(0.001, Math.max(boundingW, boundingH));

      if (circularity > 0.55) {
        // Recognized Circle / Ellipse
        stroke.kind = "shape";
        stroke.shape = aspectRatio > 0.8 ? "circle" : "ellipse";
        stroke.start = { x: minX, y: minY };
        stroke.end = { x: maxX, y: maxY };
        delete stroke.points;
        return true;
      } else if (aspectRatio > 0.3) {
        // Recognized Rectangle / Square
        stroke.kind = "shape";
        stroke.shape = aspectRatio > 0.85 ? "square" : "rectangle";
        stroke.start = { x: minX, y: minY };
        stroke.end = { x: maxX, y: maxY };
        delete stroke.points;
        return true;
      }
    }

    return false;
  }

  function setTool(toolName) {
    if (currentTool !== toolName) {
      clearTempSelection(false);
    }
    const leavingSelect = currentTool === "select" && toolName !== "select";
    currentTool = toolName;
    if (leavingSelect) {
      // Clear ALL selection residue so it cannot intercept next tool
      cleanupSelectState();
    }
    updateToolButtons();
    updateCanvasCursor(toolName);
    console.debug("[INFI-BOARD] currentTool changed to:", toolName);
  }

  function setActiveDrawTool(tool) {
    clearTempSelection(false);
    const leavingSelect = currentTool === "select";
    activeDrawTool = tool;
    currentTool = tool;
    if (leavingSelect) cleanupSelectState();
    syncDrawControls();
    updateToolButtons();
    updateCanvasCursor(tool);
    setStatus("Tool: " + tool);
    console.debug("[INFI-BOARD] currentTool changed to:", tool);
  }

  function setActiveTool(tool) {
    if (
      tool === "pen" ||
      tool === "pencil" ||
      tool === "highlighter" ||
      tool === "aiShapePen" ||
      tool === "emoji"
    ) {
      setActiveDrawTool(tool);
      return;
    }
    setTool(tool);
    setStatus("Tool: " + tool);
  }

  const _perfModePointerIds = new Set();

  function setDrawingPerformanceMode(active, pointerId = null) {
    if (active) {
      _perfModePointerIds.add(pointerId || "global");
    } else if (pointerId != null) {
      _perfModePointerIds.delete(pointerId);
    } else {
      _perfModePointerIds.clear();
    }
    if (appEl)
      appEl.classList.toggle("is-drawing", _perfModePointerIds.size > 0);
  }

  const CLASSROOMS_STORAGE_KEY = "infiboard_classrooms_v1";
  const ACTIVE_CLASSROOM_STORAGE_KEY = "infiboard_active_classroom_v1";

  function loadClassroomsFromStorage() {
    try {
      const raw = localStorage.getItem(CLASSROOMS_STORAGE_KEY);
      const parsed = raw ? JSON.parse(raw) : [];
      return Array.isArray(parsed) ? parsed : [];
    } catch (err) {
      // Storage blocked (e.g. privacy mode) or corrupted data â€” start fresh
      // instead of crashing the app.
      return [];
    }
  }

  function saveClassroomsToStorage(list) {
    try {
      localStorage.setItem(CLASSROOMS_STORAGE_KEY, JSON.stringify(list || []));
    } catch (err) {
      // Non-fatal: classroom will just not survive a reload this time.
    }
  }

  function loadActiveClassroomFromStorage() {
    try {
      return localStorage.getItem(ACTIVE_CLASSROOM_STORAGE_KEY) || null;
    } catch (err) {
      return null;
    }
  }

  function saveActiveClassroomToStorage(id) {
    try {
      if (id) localStorage.setItem(ACTIVE_CLASSROOM_STORAGE_KEY, id);
      else localStorage.removeItem(ACTIVE_CLASSROOM_STORAGE_KEY);
    } catch (err) {
      // Non-fatal.
    }
  }

  const remoteState = {
    classrooms: loadClassroomsFromStorage(),
    activeClassroomId: loadActiveClassroomFromStorage(),
    sessions: new Map(),
    history: new Map(),
    attendance: [],
  };

  let currentPdfInfiCloudMessageId = "";
  let currentPdfInfiCloudFileId = "";
  let currentPdfLocalFileKey = "";
  let pdfLocalDirty = false;
  let infiCloudAnnotationSaveTimer = null;
  let latestInfiCloudAction = "Auto saved";

  const isHttpOrigin =
    window.location.protocol === "http:" ||
    window.location.protocol === "https:";
  const INFI_CLOUD_KEY_STORAGE_KEY = "infi_cloud_api_key";
  let infiCloudProxyStatus = null; // null = unchecked, true = available, false = unavailable
  let _infiCloudKeyPromptPromise = null;

  function hasDirectInfiCloudCredentials(token, chatId) {
    return (
      Boolean(INFI_CLOUD_API_BASE) &&
      Boolean(token) &&
      token !== "PASTE_BOT_TOKEN_HERE" &&
      Boolean(chatId)
    );
  }

  function getInfiCloudProxyKey() {
    let storedKey = "";
    try {
      storedKey = localStorage.getItem(INFI_CLOUD_KEY_STORAGE_KEY) || "";
    } catch {
      storedKey = "";
    }
    return (window.ENV?.INFI_CLOUD_API_KEY || storedKey).trim();
  }

  function setInfiCloudProxyKey(key) {
    const trimmed = (key || "").trim();
    try {
      if (trimmed) {
        localStorage.setItem(INFI_CLOUD_KEY_STORAGE_KEY, trimmed);
      } else {
        localStorage.removeItem(INFI_CLOUD_KEY_STORAGE_KEY);
      }
    } catch {
      // Non-fatal.
    }
  }

  function usingInfiCloudProxy() {
    return (
      isHttpOrigin &&
      !hasDirectInfiCloudCredentials(INFI_CLOUD_BOT_TOKEN, INFI_CLOUD_CHANNEL_ID)
    );
  }

  function canUseInfiCloudProxy() {
    return (
      usingInfiCloudProxy() &&
      infiCloudProxyStatus === true &&
      Boolean(getInfiCloudProxyKey())
    );
  }

  function resolveInfiCloudEndpoint(method, botToken) {
    if (INFI_CLOUD_API_BASE && botToken && botToken !== "PASTE_BOT_TOKEN_HERE") {
      return INFI_CLOUD_API_BASE + "/bot" + botToken + "/" + method;
    }
    return "/api/cloud/" + method;
  }

  function resolveInfiCloudFileUrl(filePath, botToken) {
    if (INFI_CLOUD_API_BASE && botToken && botToken !== "PASTE_BOT_TOKEN_HERE") {
      return INFI_CLOUD_API_BASE + "/file/bot" + botToken + "/" + filePath;
    }
    return "/api/cloud/file/" + filePath;
  }

  async function refreshInfiCloudProxyStatus() {
    if (!usingInfiCloudProxy()) {
      infiCloudProxyStatus = false;
      return null;
    }
    try {
      const headers = {};
      const key = getInfiCloudProxyKey();
      if (key) headers["X-INFI-Cloud-Key"] = key;
      const res = await fetch("/api/cloud/status", {
        cache: "no-store",
        headers,
      });
      const data = res.ok ? await res.json().catch(() => null) : null;
      if (data && typeof data.configured === "boolean") {
        infiCloudProxyStatus = Boolean(
          data.configured && data.authConfigured !== false,
        );
      } else {
        infiCloudProxyStatus = false;
      }
      return data;
    } catch {
      infiCloudProxyStatus = false;
      return null;
    }
  }

  if (usingInfiCloudProxy()) {
    refreshInfiCloudProxyStatus();
  }

  /**
   * Prompt an authorized user for the server's INFI_CLOUD_API_KEY when invoking
   * a manual INFI-CLOUD action through the Cloudflare Pages proxy.
   */
  async function ensureInfiCloudProxyAuth(
    promptMessage = "Enter the INFI-CLOUD access key to sync with the server:",
  ) {
    if (!usingInfiCloudProxy()) return true;

    const status = await refreshInfiCloudProxyStatus();
    if (infiCloudProxyStatus !== true) {
      if (status && status.authConfigured === false) {
        showStatusToast("INFI_CLOUD_API_KEY is not configured on the server");
      } else {
        showStatusToast("INFI-CLOUD is unavailable on this local server");
      }
      return false;
    }

    if (getInfiCloudProxyKey()) {
      if (status?.authenticated === true) return true;
      // Stored key was rejected by the server; clear it and ask again.
      setInfiCloudProxyKey("");
    }

    if (!_infiCloudKeyPromptPromise) {
      _infiCloudKeyPromptPromise = (async () => {
        const entered = await appPrompt(
          promptMessage,
          "",
          "INFI-CLOUD Access Key",
          {
            inputType: "password",
            placeholder: "Access key...",
          },
        );
        if (!entered) return false;

        setInfiCloudProxyKey(entered);
        const verified = await refreshInfiCloudProxyStatus();
        if (!verified || verified.authenticated !== true) {
          setInfiCloudProxyKey("");
          showStatusToast("Invalid INFI-CLOUD access key");
          return false;
        }
        return true;
      })().finally(() => {
        _infiCloudKeyPromptPromise = null;
      });
    }
    return _infiCloudKeyPromptPromise;
  }

  async function fetchInfiCloud(url, options = {}, usesProxy = usingInfiCloudProxy()) {
    if (!usesProxy) {
      return fetch(url, options);
    }
    const headers = new Headers(options.headers || {});
    const proxyKey = getInfiCloudProxyKey();
    if (proxyKey) {
      headers.set("X-INFI-Cloud-Key", proxyKey);
    }
    const response = await fetch(url, { ...options, headers });
    if (response.status === 401) {
      setInfiCloudProxyKey("");
    }
    return response;
  }

  function infiCloudDirectConfigured() {
    return (
      hasDirectInfiCloudCredentials(
        INFI_CLOUD_BOT_TOKEN,
        INFI_CLOUD_CHANNEL_ID,
      ) || canUseInfiCloudProxy()
    );
  }

  function infiCloudBotEndpoint(method) {
    const directToken = hasDirectInfiCloudCredentials(
      INFI_CLOUD_BOT_TOKEN,
      INFI_CLOUD_CHANNEL_ID,
    )
      ? INFI_CLOUD_BOT_TOKEN
      : "";
    return resolveInfiCloudEndpoint(method, directToken);
  }

  function infiCloudSaveFailureMessage() {
    return "INFI-CLOUD save failed. Check bot token, channel ID, access key, or internet.";
  }

  async function infiCloudDirectRequest(method, options = {}, retries = 3) {
    if (!infiCloudDirectConfigured()) {
      const error = new Error("INFI-CLOUD bot token is not configured");
      error.code = "API_NOT_CONFIGURED";
      throw error;
    }
    if (!navigator.onLine) {
      const error = new Error("Internet required to save");
      error.code = "OFFLINE";
      throw error;
    }
    let lastError;
    for (let i = 0; i < retries; i++) {
      const response = await fetchInfiCloud(infiCloudBotEndpoint(method), options);
      const result = await response.json().catch(() => null);
      if (response.ok && result && result.ok !== false) {
        return result.result;
      }
      if (response.status === 429) {
        const waitTime = (result?.parameters?.retry_after || 1.5) * 1000;
        await new Promise((r) => setTimeout(r, waitTime));
        lastError = new Error(result?.description || "Too Many Requests");
        continue; // retry
      }
      const error = new Error(
        result?.description || "INFI-CLOUD request failed: " + response.status,
      );
      error.code = "INFI-CLOUD_FAILED";
      error.infiCloudResult = result;
      throw error;
    }
    throw lastError || new Error("INFI-CLOUD request failed after retries");
  }

  async function infiCloudSendMessage(text) {
    return infiCloudDirectRequest("sendMessage", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        chat_id: INFI_CLOUD_CHANNEL_ID,
        text: text,
        disable_web_page_preview: true,
      }),
    });
  }

  async function infiCloudEditMessageText(messageId, text) {
    return infiCloudDirectRequest("editMessageText", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        chat_id: INFI_CLOUD_CHANNEL_ID,
        message_id: messageId,
        text: text,
        disable_web_page_preview: true,
      }),
    });
  }

  async function infiCloudPinChatMessage(messageId) {
    return infiCloudDirectRequest("pinChatMessage", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        chat_id: INFI_CLOUD_CHANNEL_ID,
        message_id: messageId,
        disable_notification: true,
      }),
    });
  }

  async function infiCloudGetChat() {
    const query = INFI_CLOUD_CHANNEL_ID
      ? "?chat_id=" + encodeURIComponent(INFI_CLOUD_CHANNEL_ID)
      : "";
    const response = await fetchInfiCloud(infiCloudBotEndpoint("getChat") + query);
    const result = await response.json().catch(() => null);
    if (!response.ok || !result || result.ok === false) {
      throw new Error(result?.description || "INFI-CLOUD getChat failed");
    }
    return result.result;
  }

  async function infiCloudSendDocument(file, caption) {
    const formData = new FormData();
    if (INFI_CLOUD_CHANNEL_ID) {
      formData.append("chat_id", INFI_CLOUD_CHANNEL_ID);
    }
    formData.append("document", file, file.name || "INFI-BOARD.pdf");
    if (caption) formData.append("caption", caption.slice(0, 1024));
    return infiCloudDirectRequest("sendDocument", {
      method: "POST",
      body: formData,
    });
  }

  async function infiCloudGetFile(fileId) {
    const query = "?file_id=" + encodeURIComponent(fileId);
    const response = await fetchInfiCloud(infiCloudBotEndpoint("getFile") + query);
    const result = await response.json().catch(() => null);
    if (!response.ok || !result || result.ok === false) {
      throw new Error(result?.description || "INFI-CLOUD file lookup failed");
    }
    return result.result;
  }

  function splitInfiCloudText(text, size = 2800) {
    const chunks = [];
    for (let i = 0; i < text.length; i += size)
      chunks.push(text.slice(i, i + size));
    return chunks.length ? chunks : [""];
  }

  async function sendInfiCloudJsonPayload(payload) {
    const compact = JSON.stringify(payload);
    if (compact.length <= 3600) {
      return [await infiCloudSendMessage(compact)];
    }

    const chunks = splitInfiCloudText(compact);
    const sent = [];
    for (let i = 0; i < chunks.length; i++) {
      if (i > 0) {
        // INFI-CLOUD rate limit: 1 msg/sec per channel
        await new Promise((r) => setTimeout(r, 1200));
      }
      const chunkEnvelope = {
        appName: "INFI-BOARD",
        type: payload.type || "annotations",
        classroomId: payload.classroomId || "",
        sessionId: payload.sessionId || "",
        chunkIndex: i,
        totalChunks: chunks.length,
        updatedAt: new Date().toISOString(),
        payload: chunks[i],
      };
      sent.push(await infiCloudSendMessage(JSON.stringify(chunkEnvelope)));
    }
    return sent;
  }

  const CLASSROOMS_PINNED_MSG_KEY = "infiboard_classrooms_pinned_msg_id";
  const CLASSROOMS_UPDATED_AT_KEY = "infiboard_classrooms_updated_at";
  let classroomInfiCloudSyncTimer = null;
  let classroomInfiCloudSyncWarned = false;

  function getCachedClassroomsPinnedMsgId() {
    try {
      return localStorage.getItem(CLASSROOMS_PINNED_MSG_KEY) || "";
    } catch (err) {
      return "";
    }
  }

  function setCachedClassroomsPinnedMsgId(id) {
    try {
      if (id) localStorage.setItem(CLASSROOMS_PINNED_MSG_KEY, String(id));
    } catch (err) {
      // Non-fatal.
    }
  }

  function getCachedClassroomsUpdatedAt() {
    try {
      return Number(localStorage.getItem(CLASSROOMS_UPDATED_AT_KEY) || 0);
    } catch (err) {
      return 0;
    }
  }

  function setCachedClassroomsUpdatedAt(ts) {
    try {
      localStorage.setItem(CLASSROOMS_UPDATED_AT_KEY, String(ts || Date.now()));
    } catch (err) {
      // Non-fatal.
    }
  }

  /**
   * Build a compact classroom-list payload that safely fits inside a single
   * InfiCloud message (~4096 char limit). Keeps only the fields actually
   * needed to repopulate the onboarding list, and trims oldest classrooms
   * first if the list is unusually large.
   */
  function buildClassroomListPayload(updatedAt) {
    const trimmed = remoteState.classrooms.map((c) => ({
      id: c.id,
      classroomName: c.classroomName || c.name || "Untitled Class",
      createdAt: c.createdAt || Date.now(),
      updatedAt: c.updatedAt || c.createdAt || Date.now(),
      lastOpenedAt: c.lastOpenedAt || c.updatedAt || c.createdAt || Date.now(),
    }));

    let list = trimmed;
    let json = JSON.stringify({
      appName: "INFI-BOARD",
      type: "classroom_list",
      updatedAt,
      classrooms: list,
    });
    while (json.length > 3800 && list.length > 1) {
      // Drop the least-recently-opened classroom until it fits.
      list = list.slice().sort((a, b) => b.lastOpenedAt - a.lastOpenedAt);
      list.pop();
      json = JSON.stringify({
        appName: "INFI-BOARD",
        type: "classroom_list",
        updatedAt,
        classrooms: list,
      });
    }
    return json;
  }

  /**
   * Push the current classroom list to InfiCloud (pinned message so it can
   * be read back later via getChat, even from a different device/browser).
   * Fire-and-forget: never throws, never blocks the UI. localStorage
   * already holds the fast/offline copy â€” this just keeps InfiCloud in
   * sync in the background.
   */
  async function pushClassroomListToInfiCloud() {
    if (!infiCloudDirectConfigured() || !navigator.onLine) return;
    try {
      const updatedAt = Date.now();
      const json = buildClassroomListPayload(updatedAt);
      const cachedId = getCachedClassroomsPinnedMsgId();

      if (cachedId) {
        try {
          await infiCloudEditMessageText(Number(cachedId), json);
          setCachedClassroomsUpdatedAt(updatedAt);
          return;
        } catch (editError) {
          // Cached message may have been deleted â€” fall through and send fresh.
        }
      }

      const sent = await infiCloudSendMessage(json);
      if (sent?.message_id) {
        setCachedClassroomsPinnedMsgId(sent.message_id);
        setCachedClassroomsUpdatedAt(updatedAt);
        try {
          await infiCloudPinChatMessage(sent.message_id);
        } catch (pinError) {
          // Bot may not be admin / lack "Pin messages" right. The message
          // is still saved and editable next time via the cached id, but
          // cross-device restore needs it pinned â€” warn the user once.
          if (!classroomInfiCloudSyncWarned) {
            classroomInfiCloudSyncWarned = true;
            console.warn(
              "INFI-BOARD: could not pin classroom list message. Give the bot 'Pin Messages' admin permission in the INFI-CLOUD channel for cross-device classroom sync.",
              pinError,
            );
          }
        }
      }
    } catch (error) {
      console.warn("INFI-BOARD: classroom list INFI-CLOUD sync failed", error);
    }
  }

  /** Debounced wrapper so rapid classroom edits don't spam InfiCloud. */
  function scheduleClassroomInfiCloudSync() {
    if (classroomInfiCloudSyncTimer) clearTimeout(classroomInfiCloudSyncTimer);
    classroomInfiCloudSyncTimer = setTimeout(() => {
      classroomInfiCloudSyncTimer = null;
      pushClassroomListToInfiCloud();
    }, 1200);
  }

  /**
   * Pull the classroom list back from InfiCloud's pinned message on boot.
   * Returns true if remoteState.classrooms was updated from InfiCloud.
   */
  async function pullClassroomListFromInfiCloud() {
    if (!infiCloudDirectConfigured() || !navigator.onLine) return false;
    try {
      const chat = await infiCloudGetChat();
      const pinned = chat?.pinned_message;
      if (!pinned || typeof pinned.text !== "string") return false;

      let data;
      try {
        data = JSON.parse(pinned.text);
      } catch (parseError) {
        return false; // Pinned message isn't our classroom-list JSON.
      }
      if (
        !data ||
        data.type !== "classroom_list" ||
        !Array.isArray(data.classrooms)
      )
        return false;

      const remoteUpdatedAt = Number(data.updatedAt || 0);
      const localUpdatedAt = getCachedClassroomsUpdatedAt();

      // Only overwrite local data if InfiCloud's copy is newer (or we have
      // nothing locally yet) â€” protects against clobbering fresh local
      // edits made while offline.
      if (
        remoteUpdatedAt > localUpdatedAt ||
        remoteState.classrooms.length === 0
      ) {
        remoteState.classrooms = data.classrooms;
        saveClassroomsToStorage(remoteState.classrooms);
        setCachedClassroomsUpdatedAt(remoteUpdatedAt || Date.now());
      }
      if (pinned.message_id) setCachedClassroomsPinnedMsgId(pinned.message_id);
      return true;
    } catch (error) {
      console.warn(
        "INFI-BOARD: could not fetch classroom list from INFI-CLOUD",
        error,
      );
      return false;
    }
  }

  function upsertClassroomMemory(classroom) {
    if (!classroom || !classroom.id) return null;
    const next = remoteState.classrooms.filter(
      (item) => item.id !== classroom.id,
    );
    next.unshift(classroom);
    remoteState.classrooms = next.sort(
      (a, b) =>
        (b.lastOpenedAt || b.updatedAt || b.createdAt || 0) -
        (a.lastOpenedAt || a.updatedAt || a.createdAt || 0),
    );
    saveClassroomsToStorage(remoteState.classrooms);
    scheduleClassroomInfiCloudSync();
    return classroom;
  }

  const LOCAL_DB_NAME = "infiboard_local_persistence_v2";
  const LOCAL_DB_VERSION = 1;
  const LOCAL_FALLBACK_STORAGE_KEY = "infiboard_local_fallback_v2";
  const LOCAL_EMERGENCY_SESSION_KEY = "infiboard_last_session_snapshot_v2";
  const LOCAL_FILE_FALLBACK_LIMIT = 3500000;

  let localDbPromise = null;
  let localIdbFailed = false;
  let localPersistenceSaveTimer = null;
  let localSessionAutosaveTimer = null;
  let lastEmergencySnapshotWrite = 0;
  const pendingLocalSessions = new Map();
  const pendingLocalHistory = new Map();
  const localPersistenceMeta = {
    hydrated: false,
    idbAvailable: false,
    lastSessionId: "",
    lastClassroomId: "",
    lastSavedAt: 0,
  };

  // =============================================
  // STORAGE CLEANUP ENGINE — prevents APK bloat
  // =============================================

  const MAX_SESSIONS_PER_CLASSROOM = 5;
  const SESSION_MAX_AGE_MS = 30 * 24 * 60 * 60 * 1000; // 30 days

  /**
   * Estimate total IndexedDB + localStorage usage in bytes.
   * Returns { bytes, formatted }.
   */
  async function estimateStorageUsage() {
    let bytes = 0;
    try {
      if (navigator.storage && navigator.storage.estimate) {
        const est = await navigator.storage.estimate();
        bytes = est.usage || 0;
      }
    } catch {}
    return {
      bytes,
      formatted:
        bytes > 0
          ? bytes > 1024 * 1024
            ? (bytes / (1024 * 1024)).toFixed(1) + " MB"
            : (bytes / 1024).toFixed(1) + " KB"
          : "unknown",
    };
  }

  /**
   * Delete sessions beyond MAX_SESSIONS_PER_CLASSROOM and older than SESSION_MAX_AGE_MS.
   * Keeps the most recent sessions per classroom.
   */
  async function cleanupOldSessions() {
    try {
      const sessions = remoteState.sessions;
      if (!sessions || !sessions.size) return { deleted: 0 };

      // Group sessions by classroomId
      const byClassroom = new Map();
      for (const [id, session] of sessions.entries()) {
        const cid = session.classroomId || "_none_";
        if (!byClassroom.has(cid)) byClassroom.set(cid, []);
        byClassroom.get(cid).push({ id, session });
      }

      const toDelete = [];
      for (const [cid, list] of byClassroom.entries()) {
        // Sort by updatedAt descending, newest first
        list.sort(
          (a, b) => (b.session.updatedAt || 0) - (a.session.updatedAt || 0),
        );
        list.forEach(({ id, session }, idx) => {
          const isOld =
            Date.now() - (session.updatedAt || 0) > SESSION_MAX_AGE_MS;
          const isExcess = idx >= MAX_SESSIONS_PER_CLASSROOM;
          const isProtected =
            id === sessionId || id === localPersistenceMeta.lastSessionId;
          if ((isOld || isExcess) && !isProtected) {
            toDelete.push(id);
          }
        });
      }

      for (const id of toDelete) {
        sessions.delete(id);
        // Also remove from IndexedDB if open
        try {
          await idbDelete("sessions", id);
        } catch {}
        // Remove from localStorage fallback if used
        try {
          const fallback = readLocalFallbackStore();
          if (Array.isArray(fallback.sessions)) {
            fallback.sessions = fallback.sessions.filter(
              (item) => item && item.id !== id,
            );
            writeLocalFallbackStore(fallback);
          }
        } catch {}
        // Remove the session from pending saves so we don't re-persist it
        pendingLocalSessions.delete(id);
      }

      return { deleted: toDelete.length };
    } catch (err) {
      console.warn("INFI-BOARD: session cleanup failed", err);
      return { deleted: 0 };
    }
  }

  /**
   * Delete PDF files in IndexedDB that are no longer referenced by any session.
   */
  async function cleanupOrphanedFiles() {
    try {
      const sessions = remoteState.sessions;
      const referencedKeys = new Set();

      for (const session of sessions.values()) {
        if (session.pdfLocalFileKey)
          referencedKeys.add(session.pdfLocalFileKey);
      }

      // Always include the currently active PDF key
      if (currentPdfLocalFileKey) referencedKeys.add(currentPdfLocalFileKey);

      let deleted = 0;
      try {
        const db = await openLocalDb();
        if (db && db.objectStoreNames.contains("files")) {
          const tx = db.transaction("files", "readwrite");
          const store = tx.objectStore("files");
          const keys = await new Promise((resolve, reject) => {
            const req = store.getAllKeys();
            req.onsuccess = () => resolve(req.result);
            req.onerror = () => reject(req.error);
          });
          for (const key of keys) {
            if (!referencedKeys.has(key)) {
              await new Promise((resolve, reject) => {
                const del = store.delete(key);
                del.onsuccess = () => resolve();
                del.onerror = () => reject(del.error);
              });
              deleted++;
            }
          }
        }
      } catch (dbErr) {
        console.warn(
          "INFI-BOARD: IndexedDB file cleanup failed, trying fallback",
          dbErr,
        );
        // Fallback: clear localStorage fallback files
        try {
          const fallback = readLocalFallbackStore();
          if (Array.isArray(fallback.files)) {
            fallback.files = fallback.files.filter(
              (item) => item && item.id && referencedKeys.has(item.id),
            );
            writeLocalFallbackStore(fallback);
          }
        } catch {}
      }

      return { deleted };
    } catch (err) {
      console.warn("INFI-BOARD: orphaned file cleanup failed", err);
      return { deleted: 0 };
    }
  }

  /**
   * Delete slide history records from IndexedDB if their session/slide no longer exists.
   */
  async function cleanupOrphanedHistory() {
    try {
      const sessions = remoteState.sessions;
      const validPageIds = new Set();
      for (const session of sessions.values()) {
        for (const p of session.pageItems || []) {
          if (p && p.id) validPageIds.add(p.id);
        }
      }
      for (const p of pageItems || []) {
        if (p && p.id) validPageIds.add(p.id);
      }
      if (validPageIds.size === 0 && !remoteState.history.size)
        return { deleted: 0 };

      let deleted = 0;
      const history = remoteState.history;
      for (const [key, doc] of history.entries()) {
        if (doc && doc.pageId && !validPageIds.has(doc.pageId)) {
          history.delete(key);
          pendingLocalHistory.delete(key);
          try {
            await idbDelete("history", key);
          } catch {}
          deleted++;
        }
      }
      return { deleted };
    } catch (err) {
      console.warn("INFI-BOARD: orphaned history cleanup failed", err);
      return { deleted: 0 };
    }
  }

  /**
   * Cap history versions per page to historyVersionLimit().
   */
  async function cleanupHistoryLimits() {
    const limit = historyVersionLimit();
    const history = remoteState.history;
    let pruned = 0;

    for (const [key, doc] of history.entries()) {
      if (doc?.versions && doc.versions.length > limit) {
        doc.versions = doc.versions.slice(0, limit);
        history.set(key, doc);
        await queueLocalHistorySave(doc);
        pruned++;
      }
    }
    return { pruned };
  }

  /**
   * Run all cleanup tasks. Returns a summary.
   */
  async function runStorageCleanup() {
    const before = await estimateStorageUsage();
    const [sessionsResult, filesResult, historyResult, orphanedHistoryResult] =
      await Promise.all([
        cleanupOldSessions(),
        cleanupOrphanedFiles(),
        cleanupHistoryLimits(),
        cleanupOrphanedHistory(),
      ]);

    // Persist any pending changes
    await flushLocalPersistenceNow().catch(() => {});

    const after = await estimateStorageUsage();
    return {
      sessionsDeleted: sessionsResult.deleted,
      filesDeleted: filesResult.deleted,
      historyPruned: historyResult.pruned,
      historyDeleted: orphanedHistoryResult.deleted,
      before,
      after,
    };
  }

  let storageCleanupTimer = null;
  function scheduleStorageCleanup(delay = 5000) {
    clearTimeout(storageCleanupTimer);
    storageCleanupTimer = setTimeout(() => {
      storageCleanupTimer = null;
      runStorageCleanup().catch(() => {});
    }, delay);
  }

  /**
   * Clear ALL local data (sessions, history, files, localStorage fallbacks).
   * Does NOT delete classrooms or active state.
   */
  async function clearAllLocalData() {
    try {
      // Clear remoteState Maps
      remoteState.sessions.clear();
      remoteState.history.clear();

      // Clear IndexedDB
      try {
        const db = await openLocalDb();
        const stores = ["sessions", "history", "files", "meta"];
        for (const storeName of stores) {
          if (db.objectStoreNames.contains(storeName)) {
            const tx = db.transaction(storeName, "readwrite");
            const store = tx.objectStore(storeName);
            await new Promise((resolve, reject) => {
              const req = store.clear();
              req.onsuccess = () => resolve();
              req.onerror = () => reject(req.error);
            });
          }
        }
      } catch {}

      // Clear localStorage fallbacks
      localStorage.removeItem(LOCAL_FALLBACK_STORAGE_KEY);
      localStorage.removeItem(LOCAL_EMERGENCY_SESSION_KEY);

      // Clear pending saves
      pendingLocalSessions.clear();
      pendingLocalHistory.clear();

      return true;
    } catch (err) {
      console.error("INFI-BOARD: clearAllLocalData failed", err);
      return false;
    }
  }

  function cloneForStorage(value) {
    if (value === undefined || value === null) return value;
    if (typeof structuredClone === "function") {
      try {
        return structuredClone(value);
      } catch {
        // Fall back to JSON below for plain board state objects.
      }
    }
    return JSON.parse(JSON.stringify(value));
  }

  function cloneArrayBuffer(buffer) {
    if (!buffer) return null;
    if (buffer instanceof ArrayBuffer) return buffer.slice(0);
    if (ArrayBuffer.isView(buffer)) {
      return buffer.buffer.slice(
        buffer.byteOffset,
        buffer.byteOffset + buffer.byteLength,
      );
    }
    return null;
  }

  function openLocalDb() {
    if (localIdbFailed || !("indexedDB" in window)) {
      return Promise.reject(new Error("IndexedDB unavailable"));
    }
    if (localDbPromise) return localDbPromise;

    localDbPromise = new Promise((resolve, reject) => {
      const request = indexedDB.open(LOCAL_DB_NAME, LOCAL_DB_VERSION);

      request.onupgradeneeded = () => {
        const db = request.result;
        if (!db.objectStoreNames.contains("sessions")) {
          const sessions = db.createObjectStore("sessions", { keyPath: "id" });
          sessions.createIndex("classroomId", "classroomId", { unique: false });
          sessions.createIndex("updatedAt", "updatedAt", { unique: false });
        }
        if (!db.objectStoreNames.contains("history")) {
          const history = db.createObjectStore("history", { keyPath: "id" });
          history.createIndex("classroomId", "classroomId", { unique: false });
          history.createIndex("pageId", "pageId", { unique: false });
        }
        if (!db.objectStoreNames.contains("files")) {
          db.createObjectStore("files", { keyPath: "id" });
        }
        if (!db.objectStoreNames.contains("meta")) {
          db.createObjectStore("meta", { keyPath: "key" });
        }
      };

      request.onsuccess = () => {
        const db = request.result;
        db.onversionchange = () => db.close();
        localPersistenceMeta.idbAvailable = true;
        resolve(db);
      };

      request.onerror = () => {
        localIdbFailed = true;
        localDbPromise = null;
        reject(request.error || new Error("IndexedDB open failed"));
      };

      request.onblocked = () => {
        console.warn(
          "INFI-BOARD: IndexedDB upgrade is blocked by another open tab.",
        );
      };
    });

    return localDbPromise;
  }

  async function idbStoreRequest(storeName, mode, requestFactory) {
    const db = await openLocalDb();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(storeName, mode);
      const store = tx.objectStore(storeName);
      let result;
      const request = requestFactory(store);
      request.onsuccess = () => {
        result = request.result;
      };
      request.onerror = () => reject(request.error || tx.error);
      tx.oncomplete = () => resolve(result);
      tx.onerror = () => reject(tx.error || request.error);
      tx.onabort = () =>
        reject(
          tx.error ||
            request.error ||
            new Error("IndexedDB transaction aborted"),
        );
    });
  }

  function idbPut(storeName, value) {
    return idbStoreRequest(storeName, "readwrite", (store) => store.put(value));
  }

  function idbGet(storeName, key) {
    return idbStoreRequest(storeName, "readonly", (store) => store.get(key));
  }

  function idbGetAll(storeName) {
    return idbStoreRequest(storeName, "readonly", (store) => store.getAll());
  }

  function idbDelete(storeName, key) {
    return idbStoreRequest(storeName, "readwrite", (store) =>
      store.delete(key),
    );
  }

  function fallbackStoreDefault() {
    return { sessions: [], history: [], files: [], meta: {} };
  }

  function readLocalFallbackStore() {
    try {
      const raw = localStorage.getItem(LOCAL_FALLBACK_STORAGE_KEY);
      const parsed = raw ? JSON.parse(raw) : fallbackStoreDefault();
      return Object.assign(fallbackStoreDefault(), parsed || {});
    } catch {
      return fallbackStoreDefault();
    }
  }

  // One localStorage key holds sessions + history + inlined PDF bytes, and the
  // origin budget is ~5 MB. A couple of large PDFs therefore push every later
  // session write over the edge; drop the biggest, least critical payload first
  // instead of silently keeping an outdated board.
  function shrinkFallbackStore(store, level) {
    const next = Object.assign({}, store);
    // fallbackUpsert prepends, so the newest record is always index 0.
    if (level >= 1) next.files = (store.files || []).slice(0, 1);
    if (level >= 2) {
      next.files = [];
      next.history = (store.history || []).slice(0, 20);
      next.sessions = (store.sessions || []).slice(0, 3);
    }
    if (level >= 3) {
      next.history = [];
      next.sessions = (store.sessions || []).slice(0, 1);
    }
    return next;
  }

  function writeLocalFallbackStore(store) {
    for (let level = 0; level <= 3; level++) {
      const candidate = level === 0 ? store : shrinkFallbackStore(store, level);
      try {
        localStorage.setItem(LOCAL_FALLBACK_STORAGE_KEY, JSON.stringify(candidate));
        if (level > 0) {
          console.warn(
            "INFI-BOARD: localStorage fallback trimmed to level " + level,
          );
        }
        return true;
      } catch (error) {
        if (level === 3) {
          console.warn("INFI-BOARD: localStorage fallback save failed", error);
          return false;
        }
      }
    }
    return false;
  }

  function fallbackUpsert(collection, record, limit = 80) {
    if (!record || !record.id) return false;
    const store = readLocalFallbackStore();
    const list = Array.isArray(store[collection]) ? store[collection] : [];
    store[collection] = [record]
      .concat(list.filter((item) => item && item.id !== record.id))
      .slice(0, limit);
    if (collection === "sessions") {
      store.meta.lastSessionId = record.id;
      store.meta.lastClassroomId = record.classroomId || "";
      store.meta.lastSavedAt = record.updatedAt || Date.now();
    }
    return writeLocalFallbackStore(store);
  }

  function fallbackGetAll(collection) {
    const store = readLocalFallbackStore();
    return Array.isArray(store[collection]) ? store[collection] : [];
  }

  async function arrayBufferToDataUrl(buffer, mime = "application/pdf") {
    const cloned = cloneArrayBuffer(buffer);
    if (!cloned) return "";
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(reader.result || "");
      reader.onerror = () =>
        reject(reader.error || new Error("FileReader failed"));
      reader.readAsDataURL(new Blob([cloned], { type: mime }));
    });
  }

  async function dataUrlToArrayBuffer(dataUrl) {
    if (!dataUrl) return null;
    const response = await fetch(dataUrl);
    return response.arrayBuffer();
  }

  async function fallbackPutFileDoc(doc) {
    if (!doc || !doc.id || !doc.buffer) return false;
    const dataUrl = await arrayBufferToDataUrl(
      doc.buffer,
      doc.mime || "application/pdf",
    );
    if (!dataUrl || dataUrl.length > LOCAL_FILE_FALLBACK_LIMIT) {
      throw new Error("PDF is too large for localStorage fallback");
    }
    return fallbackUpsert(
      "files",
      Object.assign({}, doc, { buffer: undefined, dataUrl }),
      12,
    );
  }

  function fallbackGetFileDoc(id) {
    return (
      fallbackGetAll("files").find((file) => file && file.id === id) || null
    );
  }

  async function persistLocalFileDoc(doc) {
    if (!doc || !doc.id) return false;
    try {
      await idbPut("files", doc);
      return true;
    } catch (error) {
      try {
        return await fallbackPutFileDoc(doc);
      } catch (fallbackError) {
        console.warn(
          "INFI-BOARD: local PDF save failed",
          fallbackError || error,
        );
        return false;
      }
    }
  }

  async function loadLocalFileBuffer(fileKey) {
    if (!fileKey) return null;
    try {
      const doc = await idbGet("files", fileKey);
      const buffer = cloneArrayBuffer(doc?.buffer);
      if (buffer) return buffer;
    } catch {
      // Fall through to localStorage fallback.
    }

    const fallbackDoc = fallbackGetFileDoc(fileKey);
    if (fallbackDoc?.dataUrl) return dataUrlToArrayBuffer(fallbackDoc.dataUrl);
    return null;
  }

  function rememberLastLocalSession(session) {
    if (!session || !session.id) return;
    localPersistenceMeta.lastSessionId = session.id;
    localPersistenceMeta.lastClassroomId = session.classroomId || "";
    localPersistenceMeta.lastSavedAt = session.updatedAt || Date.now();
  }

  async function persistLocalMetaNow() {
    const entries = [
      { key: "lastSessionId", value: localPersistenceMeta.lastSessionId || "" },
      {
        key: "lastClassroomId",
        value: localPersistenceMeta.lastClassroomId || "",
      },
      {
        key: "lastSavedAt",
        value: localPersistenceMeta.lastSavedAt || Date.now(),
      },
    ];
    try {
      await Promise.all(entries.map((entry) => idbPut("meta", entry)));
    } catch {
      const store = readLocalFallbackStore();
      for (const entry of entries) store.meta[entry.key] = entry.value;
      writeLocalFallbackStore(store);
    }
  }

  function writeEmergencySessionSnapshot(session, force = false) {
    if (!session || !session.id) return;
    const now = Date.now();
    if (!force && now - lastEmergencySnapshotWrite < 2000) return;
    lastEmergencySnapshotWrite = now;

    const serialize = (keepAllPages) => {
      const snapshot = cloneForStorage(session);
      // Undo history is what makes this payload big enough to worry about;
      // the annotations themselves are the work we are trying to survive with.
      snapshot.annotationHistory = {};
      snapshot.redoHistory = {};
      if (!keepAllPages) {
        const pageId = snapshot.pageItems?.[snapshot.currentIndex || 0]?.id;
        snapshot.annotations =
          pageId && snapshot.annotations?.[pageId]
            ? { [pageId]: snapshot.annotations[pageId] }
            : {};
      }
      return JSON.stringify(snapshot);
    };

    try {
      // Full board first, even in performance mode: this snapshot is the only
      // durable thing the unload handler can write, and dropping the other
      // pages' ink here silently deleted work whenever the async IndexedDB
      // flush was cut off by the page tearing down.
      localStorage.setItem(LOCAL_EMERGENCY_SESSION_KEY, serialize(true));
    } catch {
      try {
        localStorage.setItem(LOCAL_EMERGENCY_SESSION_KEY, serialize(false));
      } catch {
        // IndexedDB remains the primary store for very large boards.
      }
    }
  }

  function readEmergencySessionSnapshot() {
    try {
      const raw = localStorage.getItem(LOCAL_EMERGENCY_SESSION_KEY);
      const session = raw ? JSON.parse(raw) : null;
      return session && session.id ? session : null;
    } catch {
      return null;
    }
  }

  async function persistLocalSessionDoc(session) {
    if (!session || !session.id) return false;
    rememberLastLocalSession(session);
    try {
      await idbPut("sessions", session);
      await persistLocalMetaNow();
      return true;
    } catch {
      fallbackUpsert("sessions", session);
      await persistLocalMetaNow();
      return false;
    }
  }

  async function persistLocalHistoryDoc(doc) {
    if (!doc || !doc.id) return false;
    try {
      await idbPut("history", doc);
      return true;
    } catch {
      fallbackUpsert("history", doc, 300);
      return false;
    }
  }

  function shouldShowLocalSaveStatus() {
    const state =
      document.getElementById("saveStatusContainer")?.dataset.state || "";
    return (
      state !== "annotations_saving" &&
      state !== "pdf_uploading" &&
      state !== "INFI-CLOUD_failed"
    );
  }

  function queueLocalSessionSave(session, options = {}) {
    if (!session || !session.id) return Promise.resolve(null);
    const snapshot = options.trustSnapshot ? session : cloneForStorage(session);
    pendingLocalSessions.set(snapshot.id, snapshot);
    rememberLastLocalSession(snapshot);
    writeEmergencySessionSnapshot(snapshot, !!options.forceEmergency);
    if (typeof updateSaveStatus === "function" && shouldShowLocalSaveStatus())
      updateSaveStatus("local_saving");

    if (options.flush) return flushLocalPersistenceNow();
    clearTimeout(localPersistenceSaveTimer);
    localPersistenceSaveTimer = setTimeout(() => {
      flushLocalPersistenceNow();
    }, options.delay ?? 350);
    return Promise.resolve(snapshot);
  }

  function queueLocalHistorySave(doc, options = {}) {
    if (!doc || !doc.id) return Promise.resolve(null);
    pendingLocalHistory.set(doc.id, cloneForStorage(doc));
    if (options.flush) return flushLocalPersistenceNow();
    clearTimeout(localPersistenceSaveTimer);
    localPersistenceSaveTimer = setTimeout(() => {
      flushLocalPersistenceNow();
    }, options.delay ?? 350);
    return Promise.resolve(doc);
  }

  async function flushLocalPersistenceNow() {
    clearTimeout(localPersistenceSaveTimer);
    localPersistenceSaveTimer = null;

    const sessions = Array.from(pendingLocalSessions.values());
    const historyDocs = Array.from(pendingLocalHistory.values());
    pendingLocalSessions.clear();
    pendingLocalHistory.clear();

    if (!sessions.length && !historyDocs.length) return;

    try {
      for (const session of sessions) await persistLocalSessionDoc(session);
      for (const doc of historyDocs) await persistLocalHistoryDoc(doc);
      lastSaveTimestamp = Date.now();
      if (
        typeof updateSaveStatus === "function" &&
        shouldShowLocalSaveStatus()
      ) {
        updateSaveStatus("local_saved");
      }
    } catch (error) {
      console.warn("INFI-BOARD: local autosave failed", error);
      if (typeof updateSaveStatus === "function" && shouldShowLocalSaveStatus())
        updateSaveStatus("retry");
    }
  }

  async function hydrateLocalPersistence() {
    if (localPersistenceMeta.hydrated) return;

    let sessions = [];
    let historyDocs = [];
    let metaEntries = [];

    try {
      [sessions, historyDocs, metaEntries] = await Promise.all([
        idbGetAll("sessions"),
        idbGetAll("history"),
        idbGetAll("meta"),
      ]);
      localPersistenceMeta.idbAvailable = true;
    } catch (error) {
      const fallback = readLocalFallbackStore();
      sessions = fallback.sessions || [];
      historyDocs = fallback.history || [];
      metaEntries = Object.entries(fallback.meta || {}).map(([key, value]) => ({
        key,
        value,
      }));
      localPersistenceMeta.idbAvailable = false;
    }

    for (const session of sessions || []) {
      if (session && session.id) remoteState.sessions.set(session.id, session);
    }

    for (const doc of historyDocs || []) {
      if (doc && doc.id) remoteState.history.set(doc.id, doc);
    }

    for (const entry of metaEntries || []) {
      if (entry && entry.key) localPersistenceMeta[entry.key] = entry.value;
    }

    const emergency = readEmergencySessionSnapshot();
    if (emergency?.id) {
      const existing = remoteState.sessions.get(emergency.id);
      if (
        !existing ||
        (emergency.updatedAt || 0) >= (existing.updatedAt || 0)
      ) {
        // The emergency snapshot trims undo history to stay small, so merging it
        // over the durable copy must not throw that history away with the ink.
        const pick = (field) =>
          Object.keys(emergency[field] || {}).length
            ? emergency[field]
            : existing?.[field] || {};
        remoteState.sessions.set(emergency.id, Object.assign({}, existing, emergency, {
          annotationHistory: pick("annotationHistory"),
          redoHistory: pick("redoHistory"),
        }));
      }
      rememberLastLocalSession(emergency);
    }

    localPersistenceMeta.hydrated = true;
    scheduleStorageCleanup(2000);
    await refreshSavedClassList().catch(() => null);
  }

  async function computeBufferHash(buffer) {
    if (!buffer) return "";
    try {
      if (
        window.crypto &&
        window.crypto.subtle &&
        window.crypto.subtle.digest
      ) {
        const hashBuffer = await window.crypto.subtle.digest("SHA-256", buffer);
        const hashArray = Array.from(new Uint8Array(hashBuffer));
        return (
          "sha256_" +
          hashArray.map((b) => b.toString(16).padStart(2, "0")).join("")
        );
      }
    } catch {}
    const view = new Uint8Array(buffer);
    let hash = 2166136261;
    const step = Math.max(1, Math.floor(view.length / 5000));
    for (let i = 0; i < view.length; i += step) {
      hash = ((hash ^ view[i]) * 16777619) >>> 0;
    }
    return "fnv_" + view.length + "_" + hash.toString(16);
  }

  function markCurrentPdfForLocalSave(fileName = currentPdfName) {
    if (!sessionId) sessionId = createId("session");
    currentPdfLocalFileKey = "pdf_" + sessionId + "_" + Date.now();
    currentPdfName = fileName || currentPdfName || "INFI-BOARD.pdf";
    pdfLocalDirty = true;
  }

  async function ensureCurrentPdfSavedLocally() {
    const hasPdfPages = pageItems.some((page) => page.type === "pdf");
    if (!hasPdfPages || !pdfBuffer) return currentPdfLocalFileKey || "";
    if (!sessionId) sessionId = createId("session");

    const buffer = cloneArrayBuffer(pdfBuffer);
    if (!buffer) return currentPdfLocalFileKey || "";

    // PDF Deduplication: use content hash of the PDF buffer as key
    const hash = await computeBufferHash(buffer);
    const dedupKey = hash
      ? "pdf_" + hash
      : currentPdfLocalFileKey || "pdf_" + sessionId + "_" + Date.now();
    currentPdfLocalFileKey = dedupKey;

    // Check if this exact PDF is already in storage
    let exists = false;
    try {
      const doc = await idbGet("files", dedupKey);
      if (doc && doc.buffer) exists = true;
    } catch {
      const fallbackDoc = fallbackGetFileDoc(dedupKey);
      if (fallbackDoc && fallbackDoc.dataUrl) exists = true;
    }

    if (exists) {
      pdfLocalDirty = false;
      return currentPdfLocalFileKey;
    }

    const saved = await persistLocalFileDoc({
      id: currentPdfLocalFileKey,
      sessionId,
      classroomId: ClassroomOnboarding.getActiveId() || "",
      name: currentPdfName || "INFI-BOARD.pdf",
      mime: "application/pdf",
      buffer,
      updatedAt: Date.now(),
    });
    if (saved) pdfLocalDirty = false;
    return currentPdfLocalFileKey;
  }

  async function restorePdfForSession(session) {
    if (
      !session ||
      !(session.pageItems || []).some((page) => page.type === "pdf")
    )
      return true;

    if (session.pdfLocalFileKey) {
      const localBuffer = await loadLocalFileBuffer(
        session.pdfLocalFileKey,
      ).catch(() => null);
      if (localBuffer) {
        pdfBuffer = cloneArrayBuffer(localBuffer);
        pdfDoc = await openPdfDocumentFromBuffer();
        currentPdfLocalFileKey = session.pdfLocalFileKey;
        pdfLocalDirty = false;
        return true;
      }
    }

    if (session.pdfInfiCloudFileId) {
      await loadPdfFromInfiCloudFileId(session.pdfInfiCloudFileId);
      if (!currentPdfLocalFileKey && pdfBuffer) {
        markCurrentPdfForLocalSave(session.pdfName || currentPdfName);
        await ensureCurrentPdfSavedLocally();
      }
      return !!pdfDoc;
    }

    return false;
  }

  function buildCurrentSessionSnapshot(options = {}) {
    const allowCreate = options.allowCreate !== false;
    if (!sessionId && allowCreate) sessionId = createId("session");
    if (!sessionId) return null;

    const hasPdfPages = pageItems.some((page) => page.type === "pdf");
    return {
      id: sessionId,
      sessionId,
      className: safeClassName(),
      classroomId: ClassroomOnboarding.getActiveId() || "",
      pdfName: currentPdfName,
      pdfInfiCloudMessageId: currentPdfInfiCloudMessageId || "",
      pdfInfiCloudFileId: currentPdfInfiCloudFileId || "",
      pdfLocalFileKey: hasPdfPages ? currentPdfLocalFileKey || "" : "",
      pageItems: cloneForStorage(pageItems),
      annotations: cloneForStorage(annotations),
      annotationHistory: cloneForStorage(annotationHistory),
      redoHistory: cloneForStorage(redoHistory),
      currentIndex: currentIndex,
      fitMode: fitMode,
      zoom: zoom,
      lastBoardBackground: lastBoardBackground,
      updatedAt: Date.now(),
    };
  }

  function getRestorableSessionId(classroomId = "") {
    const lastId =
      localPersistenceMeta.lastSessionId ||
      readEmergencySessionSnapshot()?.id ||
      "";
    const last = lastId ? remoteState.sessions.get(lastId) : null;
    if (last && (!classroomId || last.classroomId === classroomId))
      return last.id;

    const latest = Array.from(remoteState.sessions.values())
      .filter((session) => !classroomId || session.classroomId === classroomId)
      .sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0))[0];
    if (latest?.id) return latest.id;

    const emergency = readEmergencySessionSnapshot();
    if (
      emergency?.id &&
      (!classroomId || emergency.classroomId === classroomId)
    ) {
      remoteState.sessions.set(emergency.id, emergency);
      return emergency.id;
    }
    return "";
  }

  function setRestoreLastSessionVisible(visible) {
    if (!restoreLastSessionBtn) return;
    if (restoreLastSessionBtn)
      restoreLastSessionBtn.classList.toggle("hidden", !visible);
  }

  async function restoreLastLocalSession(options = {}) {
    await hydrateLocalPersistence();
    const classroomId =
      options.classroomId || ClassroomOnboarding.getActiveId() || "";
    const id = getRestorableSessionId(classroomId);
    if (!id) {
      if (!options.silent) await appAlert("No saved local session found.");
      setRestoreLastSessionVisible(false);
      return null;
    }

    const session = await loadClassSession(id, {
      silent: !!options.silent,
      recordHistory: false,
    });
    if (session) {
      setRestoreLastSessionVisible(false);
      setStatus("Last session restored");
    } else {
      setRestoreLastSessionVisible(true);
    }
    return session;
  }

  function scheduleLocalBoardAutosave(actionLabel = "Auto saved") {
    if (!pageItems.length && !sessionId) return;
    clearTimeout(localSessionAutosaveTimer);
    const delay = isPerfMode() ? 2500 : 1500;
    localSessionAutosaveTimer = setTimeout(() => {
      localSessionAutosaveTimer = null;
      saveClassSession({
        silent: true,
        skipInfiCloudSave: true,
        localOnly: true,
        action: actionLabel,
      }).catch((error) =>
        console.warn("INFI-BOARD: local board autosave failed", error),
      );
    }, delay);
  }

  function saveSessionBeforeUnload() {
    if (!pageItems.length && !sessionId) return;
    try {
      const session = buildCurrentSessionSnapshot({ allowCreate: false });
      if (!session) return;
      remoteState.sessions.set(session.id, session);
      writeEmergencySessionSnapshot(session, true);
      pendingLocalSessions.set(session.id, cloneForStorage(session));
      flushLocalPersistenceNow();
    } catch (error) {
      console.warn("INFI-BOARD: beforeunload local snapshot failed", error);
    }
  }

  function getHistoryDoc(key) {
    return Promise.resolve(remoteState.history.get(key) || null);
  }

  function putHistoryDoc(doc) {
    if (doc && doc.id) remoteState.history.set(doc.id, doc);
    if (doc && doc.id) queueLocalHistorySave(doc);
    return Promise.resolve(doc);
  }

  function buildInfiCloudPages() {
    return pageItems.map((page) => {
      const copy = cloneForStorage(page);
      return copy;
    });
  }

  function flattenInfiCloudAnnotations() {
    const flat = [];
    for (const [pageId, strokes] of Object.entries(annotations)) {
      for (const stroke of strokes || []) {
        flat.push(Object.assign({ pageId }, cloneForStorage(stroke)));
      }
    }
    return flat;
  }

  function collectInfiCloudHistory() {
    const docs = Array.from(remoteState.history.values());
    if (!isPerfMode()) return docs.map((doc) => cloneForStorage(doc));
    return docs.slice(-80).map((doc) => {
      const copy = cloneForStorage(doc);
      if (Array.isArray(copy.versions))
        copy.versions = copy.versions.slice(0, 8);
      return copy;
    });
  }

  function buildAnnotationsInfiCloudPayload(action = "Auto saved") {
    return {
      appName: "INFI-BOARD",
      type: "annotations",
      classroomId: ClassroomOnboarding.getActiveId() || "",
      sessionId: sessionId || "",
      pdfInfiCloudMessageId: currentPdfInfiCloudMessageId || "",
      pdfInfiCloudFileId: currentPdfInfiCloudFileId || "",
      pages: buildInfiCloudPages(),
      annotations: flattenInfiCloudAnnotations(),
      history: collectInfiCloudHistory(),
      action: action || "Auto saved",
      updatedAt: new Date().toISOString(),
    };
  }

  async function saveAnnotationsToInfiCloudNow(action = latestInfiCloudAction) {
    if (!pageItems.length) return;
    updateSaveStatus("annotations_saving");
    try {
      await sendInfiCloudJsonPayload(buildAnnotationsInfiCloudPayload(action));
      lastSaveTimestamp = Date.now();
      updateSaveStatus("saved");
      setStatus("Saved to INFI-CLOUD");
    } catch (error) {
      console.error("INFI-CLOUD annotation save failed", error);
      updateSaveStatus(
        error.code === "OFFLINE" ? "offline" : "INFI-CLOUD_failed",
      );
      setStatus("INFI-CLOUD save failed");
    }
  }

  function scheduleAnnotationInfiCloudSave(action = "Auto saved") {
    latestInfiCloudAction = action || "Auto saved";
    updateSaveStatus("annotations_saving");
    clearTimeout(infiCloudAnnotationSaveTimer);
    const delay = isPerfMode() ? 5000 : 2500; // Perf: longer debounce = fewer IndexedDB writes
    infiCloudAnnotationSaveTimer = setTimeout(() => {
      infiCloudAnnotationSaveTimer = null;
      saveAnnotationsToInfiCloudNow(latestInfiCloudAction);
    }, delay);
  }

  async function uploadPdfToInfiCloud(file) {
    if (!file) return null;
    updateSaveStatus("pdf_uploading");
    const caption = [
      "INFI-BOARD PDF Upload",
      "classroomId: " + (ClassroomOnboarding.getActiveId() || ""),
      "sessionId: " + (sessionId || ""),
      "fileName: " + file.name,
      "uploadedAt: " + new Date().toISOString(),
    ].join("\n");
    const message = await infiCloudSendDocument(file, caption);
    currentPdfInfiCloudMessageId = message?.message_id
      ? String(message.message_id)
      : "";
    currentPdfInfiCloudFileId = message?.document?.file_id || "";
    updateSaveStatus("saved");
    setStatus("PDF uploaded to INFI-CLOUD");
    return message;
  }

  async function testInfiCloudSave() {
    const nuSendBtn = document.getElementById("testINFI-CLOUDBtn");
    if (!(await ensureInfiCloudProxyAuth())) {
      showStatusToast("INFI-CLOUD requires a valid access key");
      return;
    }
    updateSaveStatus("annotations_saving");
    try {
      await infiCloudSendMessage("INFI-BOARD INFI-CLOUD direct sync working");
      updateSaveStatus("saved");
      setStatus("INFI-CLOUD test message sent");
      if (nuSendBtn) {
        nuSendBtn.classList.add("is-sent");
        setTimeout(() => nuSendBtn.classList.remove("is-sent"), 2600);
      }
    } catch (error) {
      console.error("INFI-CLOUD test failed", error);
      updateSaveStatus(
        error.code === "OFFLINE" ? "offline" : "INFI-CLOUD_failed",
      );
      setStatus("INFI-CLOUD save failed");
      if (nuSendBtn) nuSendBtn.classList.remove("is-sent");
      await appAlert(infiCloudSaveFailureMessage());
    }
  }

  async function loadPdfFromInfiCloudFileId(fileId) {
    if (!fileId) return false;
    updateSaveStatus("pdf_uploading");
    clearPdfRenderMemory();
    const fileInfo = await infiCloudGetFile(fileId);
    if (!fileInfo?.file_path) throw new Error("INFI-CLOUD file path missing");
    const directToken = hasDirectInfiCloudCredentials(
      INFI_CLOUD_BOT_TOKEN,
      INFI_CLOUD_CHANNEL_ID,
    )
      ? INFI_CLOUD_BOT_TOKEN
      : "";
    const fileUrl = resolveInfiCloudFileUrl(fileInfo.file_path, directToken);
    const response = await fetchInfiCloud(fileUrl, {}, !directToken);
    if (!response.ok) throw new Error("INFI-CLOUD PDF download failed");
    const arrayBuffer = await response.arrayBuffer();
    pdfBuffer = arrayBuffer;
    pdfDoc = await openPdfDocumentFromBuffer();
    markCurrentPdfForLocalSave(currentPdfName || "INFI-CLOUD PDF");
    clearThumbnailCaches();
    if (!pageItems.length) {
      pageItems = [];
      for (let i = 1; i <= pdfDoc.numPages; i++) {
        pageItems.push({
          id: (sessionId || "session") + "_pdf_" + i,
          type: "pdf",
          pdfPage: i,
        });
      }
    }
    return true;
  }

  function parseInfiCloudJsonRecords(text) {
    const trimmed = (text || "").trim();
    if (!trimmed) return [];
    try {
      const parsed = JSON.parse(trimmed);
      return Array.isArray(parsed) ? parsed : [parsed];
    } catch {
      const records = [];
      const parts = trimmed.split(/\n\s*(?=\{)/g);
      for (const part of parts) {
        try {
          records.push(JSON.parse(part.trim()));
        } catch {
          // Ignore non-JSON separator text.
        }
      }
      return records;
    }
  }

  function rebuildInfiCloudJsonPayload(records) {
    if (!records.length) throw new Error("No JSON found");
    const chunks = records.filter(
      (record) =>
        Number.isFinite(Number(record.chunkIndex)) &&
        record.payload !== undefined,
    );
    if (chunks.length) {
      const total = Number(chunks[0].totalChunks || chunks.length);
      if (chunks.length < total)
        throw new Error("Missing one or more INFI-CLOUD JSON chunks");
      const joined = chunks
        .sort((a, b) => Number(a.chunkIndex) - Number(b.chunkIndex))
        .map((chunk) => String(chunk.payload || ""))
        .join("");
      return JSON.parse(joined);
    }
    const first = records[0];
    if (
      first?.payload &&
      (first.payload.pages ||
        first.payload.pageItems ||
        first.payload.annotations)
    )
      return first.payload;
    return first;
  }

  function normalizeImportedAnnotations(value) {
    if (!value) return {};
    if (!Array.isArray(value)) return value;
    const grouped = {};
    for (const item of value) {
      const pageId = item.pageId || item.page || currentPageId();
      const copy = Object.assign({}, item);
      delete copy.pageId;
      delete copy.page;
      if (!grouped[pageId]) grouped[pageId] = [];
      grouped[pageId].push(copy);
    }
    return grouped;
  }

  async function applyInfiCloudJsonRestore(payload, options = {}) {
    const data =
      payload?.payload && (payload.payload.pages || payload.payload.annotations)
        ? payload.payload
        : payload;
    if (!data) throw new Error("Invalid INFI-CLOUD JSON");

    sessionId = data.sessionId || sessionId || createId("session");
    currentPdfInfiCloudMessageId =
      options.messageId ||
      data.pdfInfiCloudMessageId ||
      currentPdfInfiCloudMessageId ||
      "";
    currentPdfInfiCloudFileId =
      options.fileId ||
      data.pdfInfiCloudFileId ||
      currentPdfInfiCloudFileId ||
      "";
    currentPdfLocalFileKey = data.pdfLocalFileKey || "";
    pdfLocalDirty = false;

    if (data.classroomId) {
      remoteState.activeClassroomId = data.classroomId;
      if (
        !remoteState.classrooms.some(
          (classroom) => classroom.id === data.classroomId,
        )
      ) {
        upsertClassroomMemory({
          id: data.classroomId,
          classroomName: data.classroomName || "Imported INFI-CLOUD Class",
          createdAt: Date.now(),
          lastOpenedAt: Date.now(),
        });
      }
    }

    pageItems = data.pages || data.pageItems || pageItems || [];
    annotations = normalizeImportedAnnotations(data.annotations);
    annotationHistory = {};
    redoHistory = {};
    remoteState.history.clear();
    for (const doc of data.history || []) {
      const id =
        doc.id ||
        [
          doc.classroomId || data.classroomId || "classroom",
          doc.pageId || "page",
        ].join("_");
      const historyDoc = Object.assign({}, doc, { id });
      remoteState.history.set(id, historyDoc);
      queueLocalHistorySave(historyDoc);
    }

    if (
      currentPdfInfiCloudFileId &&
      pageItems.some((page) => page.type === "pdf")
    ) {
      await loadPdfFromInfiCloudFileId(currentPdfInfiCloudFileId).catch(
        (error) => {
          console.warn("INFI-CLOUD PDF restore failed", error);
          setStatus("JSON restored. PDF file_id could not be downloaded.");
        },
      );
    }

    if (pageItems.length) {
      currentIndex = 0;
      emptyBox.classList.add("hidden");
      stage.classList.remove("hidden");
      await renderCurrentPage();
      renderThumbnails();
    }

    await saveClassSession({
      silent: true,
      skipInfiCloudSave: true,
      flushLocal: true,
    });
    updateSaveStatus("temporary");
    setStatus("INFI-CLOUD JSON imported");
  }

  function openInfiCloudImportDialog() {
    const backdrop = document.createElement("div");
    backdrop.className = "app-dialog-backdrop";
    backdrop.innerHTML = `
        <div class="app-dialog" role="dialog" aria-modal="true" aria-label="Import INFI-CLOUD JSON" style="width:min(620px, calc(100vw - 28px));">
          <div class="app-dialog-head">Import INFI-CLOUD JSON</div>
          <div class="app-dialog-body">
            <textarea id="INFI-CLOUDJsonInput" style="width:100%; min-height:220px; resize:vertical; border-radius:12px; padding:12px; background:rgba(255,255,255,0.08); color:#fff; border:1px solid rgba(255,255,255,0.15);" placeholder="Paste full annotation JSON or INFI-CLOUD chunk JSON array"></textarea>
            <div style="display:grid; grid-template-columns:1fr 1fr; gap:10px; margin-top:10px;">
              <input id="INFI-CLOUDFileIdInput" style="min-width:0; border-radius:10px; padding:10px; background:rgba(255,255,255,0.08); color:#fff; border:1px solid rgba(255,255,255,0.15);" placeholder="PDF file_id (optional)" />
              <input id="INFI-CLOUDMessageIdInput" style="min-width:0; border-radius:10px; padding:10px; background:rgba(255,255,255,0.08); color:#fff; border:1px solid rgba(255,255,255,0.15);" placeholder="PDF message_id (optional)" />
            </div>
          </div>
          <div class="app-dialog-actions">
            <button class="darkbtn" data-dialog-action="cancel">Cancel</button>
            <button class="success" data-dialog-action="import">Import</button>
          </div>
        </div>


      `;

    const close = () => {
      document.removeEventListener("keydown", keyHandler);
      backdrop.remove();
    };

    const importNow = async () => {
      try {
        const records = parseInfiCloudJsonRecords(
          backdrop.querySelector("#INFI-CLOUDJsonInput").value,
        );
        const payload = rebuildInfiCloudJsonPayload(records);
        await applyInfiCloudJsonRestore(payload, {
          fileId: backdrop.querySelector("#INFI-CLOUDFileIdInput").value.trim(),
          messageId: backdrop
            .querySelector("#INFI-CLOUDMessageIdInput")
            .value.trim(),
        });
        close();
      } catch (error) {
        console.error("INFI-CLOUD JSON import failed", error);
        await appAlert(
          "Import failed. Paste valid INFI-BOARD INFI-CLOUD JSON or all chunks.",
        );
      }
    };

    backdrop.addEventListener("click", (event) => {
      const action = event.target.closest("[data-dialog-action]")?.dataset
        .dialogAction;
      if (action === "cancel" || event.target === backdrop) close();
      if (action === "import") importNow();
    });

    const keyHandler = (event) => {
      if (event.key === "Escape") close();
    };
    document.addEventListener("keydown", keyHandler);
    document.body.appendChild(backdrop);
    backdrop.querySelector("#INFI-CLOUDJsonInput").focus();
  }

  async function saveInfiCloudRecord(type, payload, meta = {}) {
    const envelope = Object.assign(
      {
        appName: "INFI-BOARD",
        type,
        classroomId:
          meta.classroomId ||
          payload.classroomId ||
          ClassroomOnboarding.getActiveId() ||
          "",
        sessionId:
          meta.sessionId || payload.sessionId || payload.id || sessionId || "",
        pageId: meta.pageId || payload.pageId || "",
        updatedAt: new Date().toISOString(),
      },
      { payload: JSON.parse(JSON.stringify(payload)) },
    );
    try {
      await sendInfiCloudJsonPayload(envelope);
      updateSaveStatus("saved");
    } catch (error) {
      console.error("INFI-CLOUD record save failed", error);
      updateSaveStatus(
        error.code === "OFFLINE" ? "offline" : "INFI-CLOUD_failed",
      );
    }
  }

  window.infiGetClassrooms = () => remoteState.classrooms.slice();
  window.infiSetClassrooms = (list) => {
    remoteState.classrooms = Array.isArray(list) ? list.slice() : [];
    saveClassroomsToStorage(remoteState.classrooms);
    scheduleClassroomInfiCloudSync();
  };
  window.infiGetActiveClassroomId = () => remoteState.activeClassroomId;
  window.infiSetActiveClassroomId = (id) => {
    remoteState.activeClassroomId = id || null;
    saveActiveClassroomToStorage(remoteState.activeClassroomId);
  };
  window.infiSaveClassroomRemote = async (classroom) => {
    upsertClassroomMemory(classroom);
    await saveInfiCloudRecord(
      "classroom",
      Object.assign({}, classroom, { updatedAt: Date.now() }),
      { classroomId: classroom.id },
    );
  };
  window.infiDeleteClassroomRemote = async (id) => {
    remoteState.classrooms = remoteState.classrooms.filter(
      (classroom) => classroom.id !== id,
    );
    saveClassroomsToStorage(remoteState.classrooms);
    scheduleClassroomInfiCloudSync();
    await saveInfiCloudRecord(
      "delete",
      {
        deletedType: "classroom",
        classroomId: id,
        deletedAt: new Date().toISOString(),
      },
      { classroomId: id },
    );
  };

  async function refreshSavedClassList() {
    savedClasses.innerHTML = '<option value="">Saved Classes</option>';
    const sessions = Array.from(remoteState.sessions.values()).sort(
      (a, b) => (b.updatedAt || 0) - (a.updatedAt || 0),
    );
    for (const s of sessions) {
      const option = document.createElement("option");
      option.value = s.id;
      const date = new Date(s.updatedAt || Date.now()).toLocaleDateString();
      option.textContent = (s.className || "Untitled") + " - " + date;
      savedClasses.appendChild(option);
    }
  }

  async function saveClassSession(options = {}) {
    const silent = !!options.silent;
    if (!pageItems.length && !sessionId) {
      if (!silent)
        await appAlert("Please open a PDF or add a blank slide first.");
      return null;
    }
    if (!sessionId) sessionId = createId("session");
    await ensureCurrentPdfSavedLocally();
    if (!pdfLocalDirty) pdfBuffer = null;

    const session = buildCurrentSessionSnapshot();
    if (!session) return null;

    ClassroomOnboarding.updateLastOpened();
    remoteState.sessions.set(session.id, session);
    await queueLocalSessionSave(session, {
      flush: !!options.flushLocal,
      forceEmergency: !!options.flushLocal,
      trustSnapshot: true,
    });
    scheduleStorageCleanup(6000);
    await refreshSavedClassList();
    if (!silent) setStatus("Saved locally");
    if (
      !options.skipLocalStatus &&
      typeof updateSaveStatus === "function" &&
      shouldShowLocalSaveStatus()
    ) {
      updateSaveStatus("local_saved");
    }
    if (!options.skipInfiCloudSave)
      scheduleAnnotationInfiCloudSave(options.action || "Session updated");
    return session;
  }

  async function loadClassSession(id, options = {}) {
    if (!id) {
      if (!options.silent) await appAlert("Saved class select karo.");
      return null;
    }
    const session = remoteState.sessions.get(id) || null;
    if (!session) {
      if (!options.silent)
        await appAlert(
          "Session is not available in this tab. Use Import INFI-CLOUD JSON to restore.",
        );
      return null;
    }

    setStatus("Loading in-memory class...");
    clearPdfRenderMemory();
    clearThumbnailCaches();
    sessionId = session.id || session.sessionId;
    classNameInput.value = session.className || "";
    currentPdfName = session.pdfName || "";
    currentPdfInfiCloudMessageId = session.pdfInfiCloudMessageId || "";
    currentPdfInfiCloudFileId = session.pdfInfiCloudFileId || "";
    currentPdfLocalFileKey = session.pdfLocalFileKey || "";
    pdfLocalDirty = false;
    pdfBuffer = null;
    pdfDoc = null;
    pageItems = cloneForStorage(session.pageItems || []);
    annotations = cloneForStorage(session.annotations || {});
    currentIndex = Math.max(
      0,
      Math.min(session.currentIndex || 0, pageItems.length - 1),
    );
    fitMode = session.fitMode || "screen";
    zoom = session.zoom || 1;
    lastBoardBackground =
      session.lastBoardBackground || lastBoardBackground || "default";
    annotationHistory = cloneForStorage(session.annotationHistory || {});
    redoHistory = cloneForStorage(session.redoHistory || {});
    selectedObjectIds = [];
    closeObjectEditor();

    // Show loading animation for PDF and thumbnail rendering
    const splash = document.getElementById("classOpenSplash");
    let splashPromise = null;
    if (splash) {
      // Clear any existing auto-hide timers
      clearTimeout(classSplashFadeTimer);
      clearTimeout(classSplashDoneTimer);
      // Show splash immediately
      splash.classList.remove("hidden", "closing");
      splash.setAttribute("aria-hidden", "false");
      void splash.offsetWidth;
      splash.classList.add("active");
      // Create a promise we can resolve when we want to hide it
      splashPromise = new Promise((resolve) => {
        window._hideSplashResolver = resolve;
      });
    }

    try {
      const hasPdfPages = pageItems.some((page) => page.type === "pdf");
      if (hasPdfPages) {
        const pdfRestored = await restorePdfForSession(session).catch(
          (error) => {
            console.warn("INFI-BOARD: PDF restore failed", error);
            return false;
          },
        );
        if (!pdfRestored)
          setStatus("Session restored. PDF file is unavailable.");
      }

      if (pageItems.length) {
        emptyBox.classList.add("hidden");
        stage.classList.remove("hidden");
        await renderCurrentPage();
      } else {
        emptyBox.classList.remove("hidden");
        stage.classList.add("hidden");
        pageInfo.textContent = "No Page";
        if (pageBadge) pageBadge.textContent = "0 / 0";
      }
      await renderThumbnails();
      updateSaveStatus("local_saved");
      if (options.recordHistory && typeof saveSlideVersion === "function")
        await saveSlideVersion("Session loaded");
      setStatus("Loaded saved local session");
      return session;
    } finally {
      // Hide loading animation when done
      if (splashPromise && window._hideSplashResolver) {
        splash.classList.add("hidden");
        splash.classList.remove("active");
        splash.setAttribute("aria-hidden", "true");
        window._hideSplashResolver();
        window._hideSplashResolver = null;
      }
    }
  }

  function clearWorkspaceForClassroom(classroomName = "") {
    clearPdfRenderMemory();
    clearThumbnailCaches();
    sessionId = "";
    currentPdfName = "";
    currentPdfInfiCloudMessageId = "";
    currentPdfInfiCloudFileId = "";
    currentPdfLocalFileKey = "";
    pdfLocalDirty = false;
    pdfBuffer = null;
    const staleDoc = pdfDoc;
    pdfDoc = null;
    if (staleDoc) {
      // Without this the outgoing document's worker and its full byte copy
      // stay reachable whenever a classroom switch leaves the board without a
      // PDF (openPdfDocumentFromBuffer only covers the re-open case).
      Promise.resolve()
        .then(() => staleDoc.destroy())
        .catch(() => {});
    }
    // Media Blob URLs are only revoked by the single-delete path, so switching
    // or importing classrooms accumulated one live URL per image/video slide.
    for (const mediaId of [...mediaObjectUrls.keys()]) releaseMediaUrl(mediaId);
    for (const [, el] of [...mediaElements.entries()]) {
      try {
        el.pause && el.pause();
      } catch (e) {}
      el.remove();
    }
    mediaElements.clear();
    pageItems = [];
    annotations = {};
    annotationHistory = {};
    redoHistory = {};
    currentIndex = 0;
    selectedObjectIds = [];
    zoom = 1;
    fitMode = "screen";
    closeObjectEditor();
    thumbList.innerHTML = "";
    thumbCount.textContent = "0";
    pageInfo.textContent = "No Page";
    if (pageBadge) pageBadge.textContent = "0 / 0";
    classSplashPromise = null;
    emptyBox.classList.remove("hidden");
    stage.classList.add("hidden");
    setStatus(classroomName ? `Ready: ${classroomName}` : "Ready");
    if (typeof updateSaveStatus === "function") updateSaveStatus("temporary");
  }

  async function loadLatestSessionForClassroom(classroomId) {
    if (!classroomId) return null;
    const latest = Array.from(remoteState.sessions.values())
      .filter((session) => session.classroomId === classroomId)
      .sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0))[0];
    if (!latest) return null;
    savedClasses.value = latest.id;
    return loadClassSession(latest.id, { silent: true, recordHistory: false });
  }

  async function activateClassroom(classroom, options = {}) {
    if (!classroom) return;
    remoteState.activeClassroomId = classroom.id;
    upsertClassroomMemory(classroom);
    classNameInput.value = classroom.classroomName;
    updateClassroomChip(classroom);

    try {
      await refreshSavedClassList();
      const loaded = await loadLatestSessionForClassroom(classroom.id);
      if (!loaded && options.clearWhenEmpty !== false) {
        clearWorkspaceForClassroom(classroom.classroomName);
        setRestoreLastSessionVisible(!!getRestorableSessionId(classroom.id));
      } else if (loaded) {
        setRestoreLastSessionVisible(false);
        setStatus("Recovered saved local session");
      }
    } catch (error) {
      console.error(error);
      setStatus("Saved session load unavailable");
      updateSaveStatus("retry");
      setRestoreLastSessionVisible(!!getRestorableSessionId(classroom.id));
    }
  }

  let classSplashPromise = null;
  let classSplashFadeTimer = null;
  let classSplashDoneTimer = null;
  const CLASS_SPLASH_TOTAL_MS = 700;
  const CLASS_SPLASH_FADE_MS = 120;

  function showClassOpenSplash() {
    const splash = document.getElementById("classOpenSplash");
    if (!splash) return Promise.resolve();
    if (classSplashPromise) return classSplashPromise;

    clearTimeout(classSplashFadeTimer);
    clearTimeout(classSplashDoneTimer);
    splash.classList.remove("hidden", "closing");
    splash.setAttribute("aria-hidden", "false");
    void splash.offsetWidth;
    splash.classList.add("active");

    classSplashPromise = new Promise((resolve) => {
      classSplashFadeTimer = setTimeout(
        () => {
          splash.classList.add("closing");
        },
        Math.max(0, CLASS_SPLASH_TOTAL_MS - CLASS_SPLASH_FADE_MS),
      );

      classSplashDoneTimer = setTimeout(() => {
        splash.classList.add("hidden");
        splash.classList.remove("active", "closing");
        splash.setAttribute("aria-hidden", "true");
        classSplashPromise = null;
        resolve();
      }, CLASS_SPLASH_TOTAL_MS);
    });

    return classSplashPromise;
  }

  function beginPdfLoadingSplash(statusText = "Opening PDF...") {
    setStatus(statusText);
    const splash = document.getElementById("classOpenSplash");
    if (!splash) return;
    clearTimeout(classSplashFadeTimer);
    clearTimeout(classSplashDoneTimer);
    classSplashPromise = null;
    splash.classList.remove("hidden", "closing");
    splash.setAttribute("aria-hidden", "false");
    void splash.offsetWidth;
    splash.classList.add("active");
  }

  function endPdfLoadingSplash() {
    const splash = document.getElementById("classOpenSplash");
    if (!splash) return;
    clearTimeout(classSplashFadeTimer);
    clearTimeout(classSplashDoneTimer);
    splash.classList.add("closing");
    classSplashDoneTimer = setTimeout(() => {
      splash.classList.add("hidden");
      splash.classList.remove("active", "closing");
      splash.setAttribute("aria-hidden", "true");
      classSplashPromise = null;
    }, 150);
  }

  window.infiShowClassSplash = showClassOpenSplash;

  async function openClassroomWithSplash(classroom, targetAppEl = appEl) {
    const splashDone = showClassOpenSplash();
    const switchBtn = document.getElementById("switchClassroomBtn");
    if (switchBtn) switchBtn.textContent = "Switch Class";

    try {
      await Promise.all([activateClassroom(classroom), splashDone]);
    } finally {
      if (targetAppEl) targetAppEl.classList.remove("co-locked");
    }
  }

  async function saveCurrentClassroomBeforeSwitch() {
    if (!pageItems.length) return;
    try {
      await flushAutoSaveNow();
      await saveClassSession({ silent: true, flushLocal: true });
      await saveSlideVersion("Classroom switched", currentPageId(), {
        silent: true,
      });
      await flushLocalPersistenceNow();
    } catch (error) {
      console.error("Classroom switch save failed", error);
      updateSaveStatus(
        error.code === "OFFLINE" ? "offline" : "INFI-CLOUD_failed",
      );
    }
  }

  // The bottom-right symbol bar now carries the actions that used to live in
  // the topbar: Open PDF, Export PDF and Clear Local Data.
  const openPdfDockBtn = document.getElementById("openPdfDockBtn");
  if (openPdfDockBtn) openPdfDockBtn.onclick = () => fileInput.click();
  if (openBtn) openBtn.onclick = () => fileInput.click();

  fileInput.onchange = async (event) => {
    const file = event.target.files[0];
    // Release the picker immediately. Leaving the old FileList in place means
    // re-choosing the same file after a failed attempt never fires "change".
    fileInput.value = "";
    if (!file) return;

    beginPdfLoadingSplash("Opening PDF...");
    try {
      const arrayBuffer = await file.arrayBuffer();
      // Parse the candidate before touching the board: a corrupt, encrypted or
      // truncated file must not destroy the session that is already on screen.
      const doc = await openPdfDocumentFromBuffer(arrayBuffer);

      opened = true;
      clearPdfRenderMemory();
      clearThumbnailCaches();
      pdfBuffer = arrayBuffer;
      currentPdfName = file.name;
      sessionId = createId("session");
      classNameInput.value =
        classNameInput.value.trim() || file.name.replace(/\.pdf$/i, "");
      markCurrentPdfForLocalSave(file.name);

      pageItems = [];
      for (let i = 1; i <= doc.numPages; i++) {
        pageItems.push({
          id: sessionId + "_pdf_" + i,
          type: "pdf",
          pdfPage: i,
        });
      }

      annotations = {};
      annotationHistory = {};
      redoHistory = {};
      currentIndex = 0;
      zoom = 1;
      fitMode = "screen";

      emptyBox.classList.add("hidden");
      stage.classList.remove("hidden");

      await renderCurrentPage();
      await renderThumbnails();
    } catch (err) {
      console.error("Failed to open PDF:", err);
      endPdfLoadingSplash();
      setStatus("Failed to open PDF");
      // Keep the previous document, pages and ink exactly as they were.
      return;
    }
    endPdfLoadingSplash();

    await ensureCurrentPdfSavedLocally();
    if (!pdfLocalDirty) pdfBuffer = null;
    try {
      await uploadPdfToInfiCloud(file);
    } catch (error) {
      console.error("PDF INFI-CLOUD upload failed", error);
      updateSaveStatus(
        error.code === "OFFLINE" ? "offline" : "INFI-CLOUD_failed",
      );
      setStatus("INFI-CLOUD save failed");
    }
    await saveClassSession({ silent: true, flushLocal: true });
    if (typeof saveSlideVersion === "function") {
      const openedPages = isPerfMode()
        ? [currentItem()].filter(Boolean)
        : pageItems;
      for (const item of openedPages) {
        await saveSlideVersion("PDF opened: " + file.name, item.id, {
          silent: true,
          updatePanel: false,
          force: true,
        });
      }
      await flushLocalPersistenceNow();
    }

    setStatus("PDF opened: " + file.name);
  };

  async function renderCurrentPage() {
    const item = currentItem();
    if (!item) {
      pageInfo.textContent = "No Page";
      if (pageBadge) pageBadge.textContent = "0 / 0";
      emptyBox.classList.remove("hidden");
      stage.classList.add("hidden");
      return;
    }

    let rendered = true;
    if (item.type === "pdf") {
      rendered = await renderPdfPage(item);
    } else {
      renderBlankPage(item);
    }
    if (rendered === false) return;

    syncSelectionWithPage();
    drawAnnotations();
    if (typeof syncMediaOverlays === "function") syncMediaOverlays();
    updatePageInfo();
    highlightActiveThumb();
    if (typeof scheduleBottomDockReset === "function")
      scheduleBottomDockReset();

    // Fix: deferred redraw to catch any async image loads that race with page switch
    // Images loaded via getCachedStrokeImage may not be ready at drawAnnotations() time
    setTimeout(() => {
      if (typeof drawAnnotations === "function") drawAnnotations();
    }, 120);
    setTimeout(() => {
      if (typeof drawAnnotations === "function") drawAnnotations();
    }, 500);
  }

  // Reusable offscreen canvas for PDF rendering (avoids GC churn)
  let _pdfOffscreenCanvas = null;
  let _pdfOffscreenCtx = null;
  let _activePdfRenderTask = null; // track running pdf.js render task
  let _pdfCancelRetryTimer = null; // one pending repaint after a cancelled render
  // Phase 3: Virtual PDF Rendering Engine (Current, Previous, Next page window)
  const _pdfPageRenderCache = new Map();
  const _pdfLoadedPageObjects = new Map(); // Store PDF.js page handles for page.cleanup()

  function _pdfCacheLimit() {
    const isLowRAM = (navigator.deviceMemory || 4) <= 4;
    return isLowRAM ? 2 : 3; // Strict 2-page limit on 4GB devices to prevent OOM
  }

  function _virtualizePdfCache(currentIndex) {
    if (typeof pageItems === "undefined" || !pageItems.length) return;
    const validPageNums = new Set();
    for (
      let i = Math.max(0, currentIndex - 1);
      i <= Math.min(pageItems.length - 1, currentIndex + 1);
      i++
    ) {
      if (pageItems[i]?.type === "pdf" && pageItems[i]?.pdfPage) {
        validPageNums.add(pageItems[i].pdfPage);
      }
    }

    // Evict any cached PDF page outside of the [current-1, current+1] window
    for (const [key, cached] of _pdfPageRenderCache.entries()) {
      const pageNum = parseInt(key.split("|")[0], 10);
      if (!validPageNums.has(pageNum)) {
        _releaseCanvasMemory(cached?.canvas);
        _pdfPageRenderCache.delete(key);
      }
    }

    // Call page.cleanup() on evicted PDF page objects.
    // Skipped while a render is still in flight: cleanup releases the
    // resources the running task is reading, and the next page turn gets
    // another chance to reclaim them.
    if (!_activePdfRenderTask) {
      for (const [pageNum, pageObj] of _pdfLoadedPageObjects.entries()) {
        if (!validPageNums.has(pageNum)) {
          try {
            if (typeof pageObj.cleanup === "function") pageObj.cleanup();
          } catch {}
          _pdfLoadedPageObjects.delete(pageNum);
        }
      }
    }
  }

  function _releaseCanvasMemory(canvas) {
    if (!canvas) return;
    try {
      const ctx = canvas.getContext("2d");
      if (ctx && typeof ctx.clearRect === "function") {
        ctx.clearRect(0, 0, canvas.width || 1, canvas.height || 1);
      }
      canvas.width = 0;
      canvas.height = 0;
    } catch {}
  }

  function _releaseObjectUrl(url) {
    if (url && typeof url === "string" && url.startsWith("blob:")) {
      try {
        URL.revokeObjectURL(url);
      } catch {}
    }
  }

  function _pdfPageCacheKey(item, viewport, dpr) {
    return [
      item.pdfPage,
      Math.round(viewport.width),
      Math.round(viewport.height),
      Number(dpr).toFixed(2),
    ].join("|");
  }

  function _touchPdfCache(key) {
    const cached = _pdfPageRenderCache.get(key);
    if (!cached) return null;
    _pdfPageRenderCache.delete(key);
    cached.lastUsed = Date.now();
    _pdfPageRenderCache.set(key, cached);
    return cached;
  }

  function _storePdfPageCache(key, sourceCanvas) {
    if (!sourceCanvas || !sourceCanvas.width || !sourceCanvas.height) return;
    const canvas = document.createElement("canvas");
    canvas.width = sourceCanvas.width;
    canvas.height = sourceCanvas.height;
    canvas.getContext("2d").drawImage(sourceCanvas, 0, 0);
    if (_pdfPageRenderCache.has(key)) {
      const previous = _pdfPageRenderCache.get(key);
      _releaseCanvasMemory(previous?.canvas);
      _pdfPageRenderCache.delete(key);
    }
    _pdfPageRenderCache.set(key, { canvas, lastUsed: Date.now() });
    while (_pdfPageRenderCache.size > _pdfCacheLimit()) {
      const oldestKey = _pdfPageRenderCache.keys().next().value;
      const oldest = _pdfPageRenderCache.get(oldestKey);
      _releaseCanvasMemory(oldest?.canvas);
      _pdfPageRenderCache.delete(oldestKey);
    }
  }

  function clearPdfPageRenderCache() {
    for (const cached of _pdfPageRenderCache.values()) {
      _releaseCanvasMemory(cached?.canvas);
    }
    _pdfPageRenderCache.clear();
  }

  function clearPdfRenderMemory() {
    if (_activePdfRenderTask) {
      try {
        _activePdfRenderTask.cancel();
      } catch (e) {}
      _activePdfRenderTask = null;
    }
    clearPdfPageRenderCache();
    // Page handles belong to the document being replaced; keeping them would
    // hand _virtualizePdfCache proxies from the old PDF.
    _pdfLoadedPageObjects.clear();
    if (typeof strokeImageCache !== "undefined" && strokeImageCache.clear) {
      for (const key of strokeImageCache.keys()) {
        if (typeof key === "string" && key.startsWith("blob:")) {
          try {
            URL.revokeObjectURL(key);
          } catch {}
        }
      }
      strokeImageCache.clear();
    }
    _releaseCanvasMemory(_pdfOffscreenCanvas);
    _pdfOffscreenCanvas = null;
    _pdfOffscreenCtx = null;
    if (_pdfCancelRetryTimer) {
      clearTimeout(_pdfCancelRetryTimer);
      _pdfCancelRetryTimer = null;
    }
    pdfRenderToken++;
  }

  async function renderPdfPage(item) {
    _virtualizePdfCache(currentIndex);

    if (!pdfDoc) {
      renderMissingPdfPage(item);
      return true;
    }

    // Cancel any in-progress render task to avoid stacking work on slow hardware
    if (_activePdfRenderTask) {
      try {
        _activePdfRenderTask.cancel();
      } catch (e) {}
      _activePdfRenderTask = null;
    }

    const token = ++pdfRenderToken;
    setStatus("Rendering PDF page...");
    const page = await pdfDoc.getPage(item.pdfPage);
    if (token !== pdfRenderToken || currentItem()?.id !== item.id) return false; // page changed while loading
    // Tracked so _virtualizePdfCache can actually call page.cleanup() on the
    // pages it evicts; without this the map stayed empty and every page ever
    // rendered kept its font/operator resources for the whole session.
    _pdfLoadedPageObjects.set(item.pdfPage, page);

    const baseViewport = page.getViewport({ scale: 1 });

    // Borderless edge-to-edge board: in screen-fit the board IS the viewport.
    const fitScreen = fitMode === "screen";
    const margin = 0;
    const availableWidth = fitScreen
      ? Math.max(360, window.innerWidth)
      : Math.max(360, viewer.clientWidth - margin);
    const availableHeight = fitScreen
      ? Math.max(360, window.innerHeight)
      : Math.max(360, viewer.clientHeight - margin);

    let baseScale = 1;

    if (fitMode === "screen") {
      baseScale = Math.min(
        availableWidth / baseViewport.width,
        availableHeight / baseViewport.height,
      );
    } else if (fitMode === "width") {
      baseScale = availableWidth / baseViewport.width;
    } else {
      baseScale = 1;
    }

    const maxScale = isPerfMode() ? 1.0 : 5;
    const finalScale = Math.max(0.2, Math.min(maxScale, baseScale * zoom));
    const viewport = page.getViewport({ scale: finalScale });

    // Screen-fit stretches the page across the whole board so it touches all
    // four screen corners (no letterbox offset, no white border). Other modes
    // draw the page at its own size.
    let boardW, boardH;
    if (fitMode === "screen") {
      boardW = Math.max(360, window.innerWidth) * zoom;
      boardH = Math.max(360, window.innerHeight) * zoom;
    } else {
      boardW = viewport.width;
      boardH = viewport.height;
    }

    // Use perf-aware DPR: cap to 1 in performance mode to halve pixel work
    const dpr = getEffectiveDPR();
    const canvasW = Math.floor(viewport.width * dpr);
    const canvasH = Math.floor(viewport.height * dpr);
    const cacheKey = _pdfPageCacheKey(item, viewport, dpr);
    const cached = _touchPdfCache(cacheKey);
    if (cached?.canvas) {
      resizeStage(boardW, boardH);
      pdfCtx.save();
      pdfCtx.setTransform(1, 0, 0, 1, 0, 0);
      pdfCtx.fillStyle = "#ffffff";
      pdfCtx.fillRect(0, 0, pdfCanvas.width, pdfCanvas.height);
      pdfCtx.restore();
      pdfCtx.drawImage(cached.canvas, 0, 0, boardW, boardH);
      setStatus("Ready");
      return true;
    }

    // Reuse offscreen canvas to avoid repeated allocation/GC
    if (!_pdfOffscreenCanvas) {
      _pdfOffscreenCanvas = document.createElement("canvas");
      _pdfOffscreenCtx = _pdfOffscreenCanvas.getContext("2d");
    }
    if (
      _pdfOffscreenCanvas.width !== canvasW ||
      _pdfOffscreenCanvas.height !== canvasH
    ) {
      _pdfOffscreenCanvas.width = canvasW;
      _pdfOffscreenCanvas.height = canvasH;
    }
    _pdfOffscreenCtx.save();
    _pdfOffscreenCtx.setTransform(1, 0, 0, 1, 0, 0);
    _pdfOffscreenCtx.fillStyle = "#ffffff";
    _pdfOffscreenCtx.fillRect(
      0,
      0,
      _pdfOffscreenCanvas.width,
      _pdfOffscreenCanvas.height,
    );
    _pdfOffscreenCtx.restore();
    _pdfOffscreenCtx.setTransform(dpr, 0, 0, dpr, 0, 0);

    // Suppress canvas shadow in performance mode (saves GPU work)
    if (isPerfMode()) {
      _pdfOffscreenCtx.shadowBlur = 0;
      _pdfOffscreenCtx.shadowColor = "transparent";
    }

    const renderTask = page.render({
      canvasContext: _pdfOffscreenCtx,
      viewport,
      background: "rgb(255,255,255)",
    });
    _activePdfRenderTask = renderTask;

    try {
      await renderTask.promise;
    } catch (e) {
      if (e && e.name === "RenderingCancelledException") {
        // A resize (e.g. returning from the system file picker) cancelled this
        // paint mid-flight, which would leave #pdfCanvas blank. Repaint once.
        if (_pdfCancelRetryTimer) clearTimeout(_pdfCancelRetryTimer);
        _pdfCancelRetryTimer = setTimeout(() => {
          _pdfCancelRetryTimer = null;
          if (currentItem()?.id === item.id) renderCurrentPage();
        }, 150);
        return false; // cancelled, skip
      }
      throw e;
    } finally {
      if (_activePdfRenderTask === renderTask) _activePdfRenderTask = null;
    }

    if (token !== pdfRenderToken || currentItem()?.id !== item.id) return false;

    _storePdfPageCache(cacheKey, _pdfOffscreenCanvas);

    resizeStage(boardW, boardH);
    pdfCtx.save();
    pdfCtx.setTransform(1, 0, 0, 1, 0, 0);
    pdfCtx.fillStyle = "#ffffff";
    pdfCtx.fillRect(0, 0, pdfCanvas.width, pdfCanvas.height);
    pdfCtx.restore();
    pdfCtx.drawImage(_pdfOffscreenCanvas, 0, 0, boardW, boardH);

    setStatus("Ready");
    return true;
  }

  function renderMissingPdfPage(item) {
    const w = Math.max(520, window.innerWidth);
    const h = Math.max(360, window.innerHeight);
    resizeStage(w, h);
    pdfCtx.fillStyle = "#ffffff";
    pdfCtx.fillRect(0, 0, w, h);
    pdfCtx.fillStyle = "#111827";
    pdfCtx.font = "700 22px Arial";
    pdfCtx.fillText("PDF unavailable", 36, 54);
    pdfCtx.font = "15px Arial";
    pdfCtx.fillText(
      "Annotations are restored. Reopen the PDF if the file was removed from browser storage.",
      36,
      84,
    );
    setStatus("PDF unavailable");
  }

  const DEFAULT_SLIDE_BG_SRC =
    "data:image/jpeg;base64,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";

  function renderBlankPage(item) {
    // Borderless edge-to-edge board: in screen-fit the blank slide covers the
    // whole viewport, so no black bars appear on any edge.
    const margin = 0;
    const availableWidth = Math.max(520, viewer.clientWidth - margin);
    const availableHeight = Math.max(360, viewer.clientHeight - margin);

    let w;
    let h;
    if (fitMode === "screen") {
      w = Math.max(availableWidth, window.innerWidth);
      h = Math.max(availableHeight, window.innerHeight);
    } else {
      w = availableWidth;
      h = (availableWidth * 9) / 16;
      if (h > availableHeight) {
        h = availableHeight;
        w = (h * 16) / 9;
      }
    }

    w *= zoom;
    h *= zoom;

    resizeStage(w, h);

    const bg = item.bg || "default";

    pdfCtx.clearRect(0, 0, w, h);

    if (bg === "green") {
      pdfCtx.fillStyle = "#154734";
      pdfCtx.fillRect(0, 0, w, h);
      addBoardNoise(pdfCtx, w, h);
    } else if (bg === "black") {
      pdfCtx.fillStyle = "#111114";
      pdfCtx.fillRect(0, 0, w, h);
    } else if (bg === "red") {
      drawRedVignetteBackground(pdfCtx, w, h);
    } else if (bg === "image" && item.bgImage) {
      pdfCtx.fillStyle = "#ffffff";
      pdfCtx.fillRect(0, 0, w, h);
      drawBackgroundImageCover(pdfCtx, item.bgImage, w, h, () => {
        if (currentItem()?.id === item.id) {
          const img = getCachedBackgroundImage(item.bgImage);
          if (img && img.complete && img.naturalWidth) {
            pdfCtx.fillStyle = "#ffffff";
            pdfCtx.fillRect(0, 0, w, h);
            drawImageCover(pdfCtx, img, w, h);
          }
          drawAnnotations();
          renderThumbnailsSoon();
        }
      });
    } else if (bg === "ruled") {
      pdfCtx.fillStyle = "#fffdf4";
      pdfCtx.fillRect(0, 0, w, h);
      pdfCtx.strokeStyle = "rgba(59, 130, 246, 0.22)";
      pdfCtx.lineWidth = 1;
      for (let y = 44; y < h; y += 34) {
        pdfCtx.beginPath();
        pdfCtx.moveTo(0, y);
        pdfCtx.lineTo(w, y);
        pdfCtx.stroke();
      }
      pdfCtx.strokeStyle = "rgba(239, 68, 68, 0.25)";
      pdfCtx.beginPath();
      pdfCtx.moveTo(70, 0);
      pdfCtx.lineTo(70, h);
      pdfCtx.stroke();
    } else if (bg === "white") {
      pdfCtx.fillStyle = "#ffffff";
      pdfCtx.fillRect(0, 0, w, h);
    } else if (bg === "grid") {
      pdfCtx.fillStyle = "#ffffff";
      pdfCtx.fillRect(0, 0, w, h);
      pdfCtx.strokeStyle = "rgba(100, 116, 139, 0.28)";
      pdfCtx.lineWidth = 1;
      for (let x = 0; x < w; x += 34) {
        pdfCtx.beginPath();
        pdfCtx.moveTo(x, 0);
        pdfCtx.lineTo(x, h);
        pdfCtx.stroke();
      }
      for (let y = 0; y < h; y += 34) {
        pdfCtx.beginPath();
        pdfCtx.moveTo(0, y);
        pdfCtx.lineTo(w, y);
        pdfCtx.stroke();
      }
    } else if (bg === "dots") {
      pdfCtx.fillStyle = "#ffffff";
      pdfCtx.fillRect(0, 0, w, h);
      pdfCtx.fillStyle = "rgba(71, 85, 105, 0.38)";
      for (let x = 22; x < w; x += 32) {
        for (let y = 22; y < h; y += 32) {
          pdfCtx.beginPath();
          pdfCtx.arc(x, y, 1.6, 0, Math.PI * 2);
          pdfCtx.fill();
        }
      }
    } else if (bg.startsWith("color:")) {
      pdfCtx.fillStyle = bg.slice(6) || "#ffffff";
      pdfCtx.fillRect(0, 0, w, h);
    } else {
      drawRedVignetteBackground(pdfCtx, w, h);
    }

    function drawRedVignetteBackground(ctx, w, h) {
      const grad = ctx.createRadialGradient(
        w / 2,
        h / 2,
        0,
        w / 2,
        h / 2,
        Math.max(w, h) * 0.75,
      );
      grad.addColorStop(0, "#9e0c1b");
      grad.addColorStop(0.35, "#68040d");
      grad.addColorStop(0.7, "#350105");
      grad.addColorStop(1, "#100002");
      ctx.fillStyle = grad;
      ctx.fillRect(0, 0, w, h);
    }

    setStatus("Blank board ready");
  }

  function getCachedBackgroundImage(src, onload = null) {
    if (!src) return null;
    let img = backgroundImageCache.get(src);
    if (!img) {
      img = new Image();
      img.onload = () => {
        if (onload) onload();
      };
      img.src = src;
      backgroundImageCache.set(src, img);
    } else if (!img.complete && onload) {
      img.addEventListener("load", onload, { once: true });
    }
    return img;
  }

  function drawImageContain(ctx, img, w, h) {
    const scale = Math.min(w / img.naturalWidth, h / img.naturalHeight);
    const dw = img.naturalWidth * scale;
    const dh = img.naturalHeight * scale;
    const dx = (w - dw) / 2;
    const dy = (h - dh) / 2;
    ctx.drawImage(img, dx, dy, dw, dh);
  }

  // Fills the entire w x h area with the image, cropping any overflow
  // (like CSS "background-size: cover"), so no empty border is left.
  function drawImageCover(ctx, img, w, h) {
    const scale = Math.max(w / img.naturalWidth, h / img.naturalHeight);
    const dw = img.naturalWidth * scale;
    const dh = img.naturalHeight * scale;
    const dx = (w - dw) / 2;
    const dy = (h - dh) / 2;
    ctx.drawImage(img, dx, dy, dw, dh);
  }

  function drawBackgroundImage(ctx, src, w, h, onload = null) {
    const img = getCachedBackgroundImage(src, onload);
    if (!img || !img.complete || !img.naturalWidth) return false;
    drawImageContain(ctx, img, w, h);
    return true;
  }

  function drawBackgroundImageCover(ctx, src, w, h, onload = null) {
    const img = getCachedBackgroundImage(src, onload);
    if (!img || !img.complete || !img.naturalWidth) return false;
    drawImageCover(ctx, img, w, h);
    return true;
  }

  function loadBackgroundImage(src) {
    return new Promise((resolve, reject) => {
      const cached = backgroundImageCache.get(src);
      if (cached?.complete && cached.naturalWidth) {
        resolve(cached);
        return;
      }

      const img = cached || new Image();
      img.onload = () => {
        backgroundImageCache.set(src, img);
        resolve(img);
      };
      img.onerror = reject;
      if (!cached) {
        img.src = src;
        backgroundImageCache.set(src, img);
      }
    });
  }

  function addBoardNoise(ctx, w, h) {
    // Perf: skip noise in perf mode; fewer random strokes otherwise
    if (isPerfMode()) return;
    ctx.save();
    ctx.globalAlpha = 0.03;
    ctx.strokeStyle = "#ffffff";
    for (let i = 0; i < 40; i++) {
      // Perf: reduced noise strokes 75→40
      const y = Math.random() * h;
      ctx.beginPath();
      ctx.moveTo(Math.random() * w, y);
      ctx.lineTo(Math.random() * w, y + Math.random() * 2);
      ctx.stroke();
    }
    ctx.restore();
  }

  function resizeStage(cssWidth, cssHeight) {
    const dpr = getEffectiveDPR();
    const w = Math.floor(cssWidth);
    const h = Math.floor(cssHeight);

    pdfCanvas.width = Math.floor(w * dpr);
    pdfCanvas.height = Math.floor(h * dpr);
    pdfCanvas.style.width = w + "px";
    pdfCanvas.style.height = h + "px";

    drawCanvas.width = Math.floor(w * dpr);
    drawCanvas.height = Math.floor(h * dpr);
    drawCanvas.style.width = w + "px";
    drawCanvas.style.height = h + "px";

    stage.style.width = w + "px";
    stage.style.height = h + "px";

    pdfCtx.setTransform(dpr, 0, 0, dpr, 0, 0);
    drawCtx.setTransform(dpr, 0, 0, dpr, 0, 0);
    strokesBaseValid = false;
    if (typeof positionMediaOverlays === "function") positionMediaOverlays();
  }

  function updatePageInfo() {
    const item = currentItem();
    if (!item) {
      pageInfo.textContent = "No PDF";
      thumbCount.textContent = "0";
      if (pageBadge) pageBadge.textContent = "0 / 0";
      return;
    }

    const label = item.type === "pdf" ? "PDF " + item.pdfPage : "Blank";
    pageInfo.textContent = `${currentIndex + 1} / ${pageItems.length} \u00b7 ${label}`;
    thumbCount.textContent = String(pageItems.length);
    if (pageBadge)
      pageBadge.textContent = `${currentIndex + 1} / ${pageItems.length}`;
  }

  // RAF-based draw throttling: avoid redundant redraws within the same animation frame
  let _drawAnnotationsRafId = null;
  let _drawAnnotationsPendingExtra = null;
  let _drawAnnotationsPendingLaser = null;
  let _drawAnnotationsPendingPredicted = null;

  // Performance: always batch draws through RAF to avoid redundant repaints
  function drawAnnotations(
    extraStroke = null,
    laserPoint = null,
    predictedPoint = null,
  ) {
    _drawAnnotationsPendingExtra = extraStroke ?? _drawAnnotationsPendingExtra;
    _drawAnnotationsPendingLaser = laserPoint ?? _drawAnnotationsPendingLaser;
    _drawAnnotationsPendingPredicted =
      predictedPoint ?? _drawAnnotationsPendingPredicted;
    if (!_drawAnnotationsRafId) {
      _drawAnnotationsRafId = requestAnimationFrame(() => {
        _drawAnnotationsRafId = null;
        _drawAnnotationsImmediate(
          _drawAnnotationsPendingExtra,
          _drawAnnotationsPendingLaser,
          _drawAnnotationsPendingPredicted,
        );
        _drawAnnotationsPendingExtra = null;
        _drawAnnotationsPendingLaser = null;
        _drawAnnotationsPendingPredicted = null;
      });
    }
  }

  function _drawAnnotationsImmediate(
    extraStroke,
    laserPoint,
    predictedPoint = null,
  ) {
    const rectW = drawCanvas.clientWidth;
    const rectH = drawCanvas.clientHeight;

    drawCtx.save();
    drawCtx.setTransform(1, 0, 0, 1, 0, 0);
    drawCtx.clearRect(0, 0, drawCanvas.width, drawCanvas.height);
    drawCtx.restore();

    const dpr = getEffectiveDPR();
    if (
      !strokesBaseValid ||
      strokesBaseCanvas.width !== Math.floor(rectW * dpr)
    ) {
      updateStrokesBase(rectW, rectH);
    }

    drawCtx.save();
    drawCtx.setTransform(1, 0, 0, 1, 0, 0);
    if (
      strokesBaseCanvas &&
      strokesBaseCanvas.width > 0 &&
      strokesBaseCanvas.height > 0
    ) {
      drawCtx.drawImage(
        strokesBaseCanvas,
        0,
        0,
        strokesBaseCanvas.width,
        strokesBaseCanvas.height,
        0,
        0,
        drawCanvas.width,
        drawCanvas.height,
      );
    }
    drawCtx.restore();

    // Live erase preview punches holes into the committed layer first, so
    // in-progress ink, selection and laser draw normally on top.
    drawEraseGestureLayer(drawCtx, rectW, rectH);

    // Shapes, cutouts/images, text and lines are protected from the eraser:
    // redraw them so the live eraser gesture never punches visual holes into them during drag.
    if (eraseGesturePaths.size) {
      const strokes = pageStrokes();
      for (const stroke of strokes) {
        if (isEraserProtectedStroke(stroke)) {
          drawStroke(drawCtx, stroke, rectW, rectH);
        }
      }
    }

    // Suppress expensive shadows in performance mode
    if (isPerfMode()) {
      drawCtx.shadowBlur = 0;
      drawCtx.shadowColor = "transparent";
    }

    // Draw actively transforming selected objects directly on top of the cached base canvas (zero full-slide redraw!)
    if (selectionTransform && selectedObjectIds.length) {
      for (const selObj of getSelectedObjects()) {
        drawStroke(drawCtx, selObj, rectW, rectH);
      }
    }

    // Draw every live ink entry (multi-pointer simultaneous strokes),
    // each with its own predicted tip.
    if (activeInk.size) {
      for (const entry of activeInk.values()) {
        const obj = entry.draft || entry.stroke;
        if (!obj) continue;
        drawStroke(drawCtx, obj, rectW, rectH);
        if (entry.predicted && entry.stroke) {
          drawPredictedStroke(
            drawCtx,
            entry.stroke,
            entry.predicted,
            rectW,
            rectH,
          );
        }
      }
    } else if (extraStroke) {
      drawStroke(drawCtx, extraStroke, rectW, rectH);
      if (predictedPoint && extraStroke)
        drawPredictedStroke(drawCtx, extraStroke, predictedPoint, rectW, rectH);
    }
    drawSelectionOverlay(drawCtx, rectW, rectH);
    drawSelectionPath(drawCtx, rectW, rectH);
    drawEraserPreview(drawCtx, rectW, rectH);
    if (laserPoint || laserTrail.length > 0) drawLaser(rectW, rectH);
  }

  function drawPredictedStroke(ctx, stroke, predictedPoint, w, h) {
    if (!stroke.points || stroke.points.length === 0) return;
    const lastPoint = stroke.points[stroke.points.length - 1];

    ctx.save();
    applyObjectTransform(ctx, stroke, w, h);
    ctx.lineCap = "round";
    ctx.lineJoin = "round";
    ctx.lineWidth = Math.max(1, (stroke.sizeRatio || 0.004) * w);
    ctx.strokeStyle = getObjectStrokeColor(stroke);
    ctx.globalAlpha =
      stroke.opacity ?? (stroke.tool === "highlighter" ? 0.36 : 1);

    ctx.beginPath();
    ctx.moveTo(lastPoint.x * w, lastPoint.y * h);
    ctx.lineTo(predictedPoint.x * w, predictedPoint.y * h);
    ctx.stroke();
    ctx.restore();
  }

  const strokeImageCache = new Map();

  function getCachedStrokeImage(src, onload = null) {
    if (!src) return null;
    if (strokeImageCache.has(src)) {
      const cached = strokeImageCache.get(src);
      if (cached.complete && cached.naturalWidth > 0) return cached;
      // Image exists in cache but not yet loaded - attach additional onload if needed
      if (onload) {
        const prevOnload = cached._pendingOnload;
        cached._pendingOnload = prevOnload
          ? () => {
              prevOnload();
              onload();
            }
          : onload;
      }
      return null;
    }
    const img = new Image();
    img.crossOrigin = "anonymous";
    img.onload = () => {
      strokeImageCache.set(src, img);
      if (img._pendingOnload) {
        img._pendingOnload();
        img._pendingOnload = null;
      }
      if (onload) onload();
      // The base cache may hold this image's placeholder; rebuild on load.
      strokesBaseValid = false;
      // Always redraw when image loads - ensures image appears after slide switch
      if (typeof drawAnnotations === "function") {
        drawAnnotations();
        // Schedule an additional redraw to handle RAF batching race
        setTimeout(() => {
          if (typeof drawAnnotations === "function") drawAnnotations();
        }, 50);
      }
    };
    img.onerror = () => {
      strokeImageCache.delete(src); // Remove broken entries so retry works
    };
    img.src = src;
    if (onload) img._pendingOnload = onload;
    strokeImageCache.set(src, img);
    return img.complete && img.naturalWidth > 0 ? img : null;
  }

  function drawImageAnnotation(ctx, stroke, w, h) {
    if (!stroke.start || !stroke.end) return;
    const rect = normalizedRect(stroke, w, h);
    const img = getCachedStrokeImage(stroke.src);

    ctx.save();
    applyObjectTransform(ctx, stroke, w, h);
    ctx.globalAlpha = stroke.opacity ?? 1;

    if (img && img.naturalWidth > 0) {
      ctx.drawImage(img, rect.x, rect.y, rect.width, rect.height);
    } else {
      ctx.fillStyle = "rgba(30, 41, 59, 0.5)";
      ctx.fillRect(rect.x, rect.y, rect.width, rect.height);
      ctx.strokeStyle = "rgba(56, 189, 248, 0.6)";
      ctx.lineWidth = 2;
      ctx.setLineDash([6, 6]);
      ctx.strokeRect(rect.x, rect.y, rect.width, rect.height);
      ctx.setLineDash([]);
    }

    const strokeW = getObjectStrokeWidthPx(stroke, w);
    if (
      stroke.strokeColor &&
      stroke.strokeColor !== "transparent" &&
      stroke.strokeColor !== "none" &&
      strokeW > 0
    ) {
      ctx.strokeStyle = getObjectStrokeColor(stroke);
      ctx.lineWidth = strokeW;
      ctx.strokeRect(rect.x, rect.y, rect.width, rect.height);
    }

    ctx.restore();
    drawObjectLabel(ctx, stroke, w, h);
  }

  function drawStroke(ctx, stroke, w, h) {
    if (stroke.kind === "image") {
      drawImageAnnotation(ctx, stroke, w, h);
      if (stroke.mediaKind) drawMediaBadge(ctx, stroke, w, h);
      return;
    }
    if (stroke.kind === "shape") {
      drawShapeAnnotation(ctx, stroke, w, h);
      return;
    }

    if (stroke.kind === "line") {
      drawLineAnnotation(ctx, stroke, w, h);
      return;
    }

    if (stroke.kind === "text") {
      drawTextAnnotation(ctx, stroke, w, h);
      return;
    }

    if (!stroke.points || stroke.points.length < 1) return;

    ctx.save();
    applyObjectTransform(ctx, stroke, w, h);
    ctx.lineCap = "round";
    ctx.lineJoin = "round";
    ctx.lineWidth = Math.max(1, (stroke.sizeRatio || 0.004) * w);
    ctx.strokeStyle = getObjectStrokeColor(stroke);
    ctx.globalAlpha =
      stroke.opacity ?? (stroke.tool === "highlighter" ? 0.36 : 1);

    if (stroke.tool === "highlighter") {
      ctx.globalCompositeOperation = "multiply";
    }

    const brush =
      stroke.brush ||
      (stroke.tool === "pencil"
        ? "pencil"
        : stroke.tool === "highlighter"
          ? "marker"
          : "round");

    if (stroke.tool === "pencil") {
      ctx.globalAlpha *= 0.78;
    }

    if (brush === "chalk") {
      const dash = 0.35;
      ctx.setLineDash([
        Math.max(1, ctx.lineWidth * dash),
        Math.max(2, ctx.lineWidth * 1.25),
      ]);
    }

    if (brush === "chinese") {
      drawChineseBrushPath(ctx, stroke.points, w, h, ctx.lineWidth);
    } else if (brush === "marker" || brush === "flat") {
      ctx.lineCap = "square";
      ctx.lineJoin = "miter";
      if (brush === "flat") {
        ctx.lineWidth = Math.max(1, ctx.lineWidth * 1.45);
        // Chisel tip: the stroke keeps a constant "blade" angle, so width
        // varies with the direction travelled instead of with time.
        const pts = stroke.points;
        for (let i = 1; i < pts.length; i++) {
          const dx = (pts[i].x - pts[i - 1].x) * w;
          const dy = (pts[i].y - pts[i - 1].y) * h;
          const angle = Math.atan2(dy, dx);
          const chisel = 0.45 + 0.55 * Math.abs(Math.cos(angle - Math.PI / 4));
          ctx.lineWidth = Math.max(
            1.5,
            (stroke.sizeRatio || 0.01) * w * chisel,
          );
          ctx.beginPath();
          ctx.moveTo(pts[i - 1].x * w, pts[i - 1].y * h);
          ctx.lineTo(pts[i].x * w, pts[i].y * h);
          ctx.stroke();
        }
      } else {
        ctx.globalAlpha *= 0.82;
        drawSmoothPath(ctx, stroke.points, w, h);
      }
    } else if (brush === "wand") {
      drawSmoothPath(ctx, stroke.points, w, h);
      ctx.setLineDash([]);
      ctx.globalAlpha *= 0.55;
      const glow = Math.max(3, ctx.lineWidth * 2.6);
      const pts = stroke.points;
      for (let i = 1; i < pts.length; i += 2) {
        ctx.beginPath();
        ctx.arc(pts[i].x * w, pts[i].y * h, glow / 2, 0, Math.PI * 2);
        ctx.fill();
      }
    } else {
      drawSmoothPath(ctx, stroke.points, w, h);
    }

    if (brush === "chalk") {
      ctx.setLineDash([]);
      ctx.globalAlpha *= 0.55;
      ctx.lineWidth = Math.max(1, ctx.lineWidth * 0.48);
      drawSmoothPath(
        ctx,
        stroke.points.filter((_, index) => index % 2 === 0),
        w,
        h,
      );
    }

    ctx.restore();
  }

  function drawChineseBrushPath(ctx, points, w, h, baseWidth) {
    if (!points || points.length < 2) {
      drawSmoothPath(ctx, points, w, h);
      return;
    }

    ctx.save();
    ctx.lineCap = "round";
    ctx.lineJoin = "round";
    for (let i = 1; i < points.length; i++) {
      const a = points[i - 1];
      const b = points[i];
      const t = i / Math.max(1, points.length - 1);
      const widthPulse = 0.45 + Math.sin(t * Math.PI) * 1.05;
      ctx.lineWidth = Math.max(1, baseWidth * widthPulse);
      ctx.beginPath();
      ctx.moveTo(a.x * w, a.y * h);
      ctx.lineTo(b.x * w, b.y * h);
      ctx.stroke();
    }

    ctx.globalAlpha *= 0.28;
    ctx.lineWidth = Math.max(1, baseWidth * 0.25);
    drawSmoothPath(ctx, points, w, h);
    ctx.restore();
  }

  function drawSmoothPath(ctx, points, w, h) {
    if (!points || !points.length) return;

    if (points.length === 1) {
      const radius = Math.max(1, ctx.lineWidth / 2);
      ctx.beginPath();
      ctx.arc(points[0].x * w, points[0].y * h, radius, 0, Math.PI * 2);
      ctx.fillStyle = ctx.strokeStyle;
      ctx.fill();
      return;
    }

    ctx.beginPath();
    ctx.moveTo(points[0].x * w, points[0].y * h);

    if (points.length === 2) {
      ctx.lineTo(points[1].x * w, points[1].y * h);
      ctx.stroke();
      return;
    }

    for (let i = 0; i < points.length - 1; i++) {
      const p0x = (points[i - 1] || points[i]).x * w;
      const p0y = (points[i - 1] || points[i]).y * h;
      const p1x = points[i].x * w;
      const p1y = points[i].y * h;
      const p2x = points[i + 1].x * w;
      const p2y = points[i + 1].y * h;
      const p3 = points[i + 2] || points[i + 1];
      const p3x = p3.x * w;
      const p3y = p3.y * h;
      ctx.bezierCurveTo(
        p1x + (p2x - p0x) / 6,
        p1y + (p2y - p0y) / 6,
        p2x - (p3x - p1x) / 6,
        p2y - (p3y - p1y) / 6,
        p2x,
        p2y,
      );
    }

    ctx.stroke();
  }

  function setupDraftStroke(ctx, stroke, w) {
    ctx.lineCap = "round";
    ctx.lineJoin = "round";
    ctx.lineWidth = Math.max(1, (stroke.sizeRatio || 0.004) * w);
    ctx.strokeStyle = getObjectStrokeColor(stroke);
    ctx.fillStyle = getObjectFillColor(stroke) || getObjectStrokeColor(stroke);
    ctx.globalAlpha = stroke.opacity ?? 1;
  }

  function pointToCanvas(point, w, h) {
    return { x: point.x * w, y: point.y * h };
  }

  function normalizedRect(stroke, w, h) {
    const a = pointToCanvas(stroke.start, w, h);
    const b = pointToCanvas(stroke.end, w, h);
    return {
      x: Math.min(a.x, b.x),
      y: Math.min(a.y, b.y),
      width: Math.abs(b.x - a.x),
      height: Math.abs(b.y - a.y),
      a,
      b,
    };
  }

  // Fast copy for plain board-object arrays (avoids JSON round-trips on hot paths).
  function cloneStrokeFast(stroke) {
    if (!stroke || typeof stroke !== "object") return stroke;
    const copy = Object.assign({}, stroke);
    if (Array.isArray(stroke.points)) {
      const pts = new Array(stroke.points.length);
      for (let i = 0; i < stroke.points.length; i++) {
        pts[i] = { x: stroke.points[i].x, y: stroke.points[i].y };
      }
      copy.points = pts;
    }
    if (stroke.start) copy.start = { x: stroke.start.x, y: stroke.start.y };
    if (stroke.end) copy.end = { x: stroke.end.x, y: stroke.end.y };
    return copy;
  }

  function clonePageObjectsFast(list) {
    return Array.isArray(list) ? list.map(cloneStrokeFast) : list;
  }

  function clamp01(value) {
    return Math.max(0, Math.min(1, value));
  }

  function roundForInput(value) {
    return Math.round(Number(value) || 0);
  }

  function getObjectStrokeColor(stroke) {
    return stroke.strokeColor || stroke.color || "#38bdf8";
  }

  function getObjectFillColor(stroke) {
    if (stroke.fillColor === "transparent" || stroke.fillColor === "none")
      return "";
    return stroke.fillColor || "";
  }

  function hasObjectFill(stroke) {
    return !!getObjectFillColor(stroke);
  }

  function getObjectStrokeWidthPx(stroke, w = drawCanvas.clientWidth) {
    return Math.max(
      1,
      (stroke.sizeRatio || stroke.strokeWidthRatio || 0.004) * Math.max(1, w),
    );
  }

  function setObjectStrokeWidthPx(stroke, px) {
    stroke.sizeRatio =
      Math.max(1, Number(px) || 1) / Math.max(1, drawCanvas.clientWidth);
  }

  function getObjectBounds(
    stroke,
    w = drawCanvas.clientWidth,
    h = drawCanvas.clientHeight,
  ) {
    if (!stroke) return null;

    if (stroke.kind === "text") {
      const size = Math.max(10, (stroke.sizeRatio || 0.025) * w);
      const lines = String(stroke.text || "").split(/\n/);
      const longest = lines.reduce(
        (max, line) => Math.max(max, line.length),
        1,
      );
      const width = Math.max(size * 2.2, longest * size * 0.58);
      const height = Math.max(size * 1.35, lines.length * size * 1.28);
      return { x: (stroke.x || 0) * w, y: (stroke.y || 0) * h, width, height };
    }

    if (
      (stroke.kind === "shape" ||
        stroke.kind === "line" ||
        stroke.kind === "image") &&
      stroke.start &&
      stroke.end
    ) {
      const rect = normalizedRect(stroke, w, h);
      const pad = Math.max(8, getObjectStrokeWidthPx(stroke, w) * 0.8);
      return {
        x: rect.x - pad,
        y: rect.y - pad,
        width: Math.max(1, rect.width + pad * 2),
        height: Math.max(1, rect.height + pad * 2),
      };
    }

    if (stroke.points?.length) {
      let minX = Infinity;
      let minY = Infinity;
      let maxX = -Infinity;
      let maxY = -Infinity;
      for (const p of stroke.points) {
        minX = Math.min(minX, p.x * w);
        minY = Math.min(minY, p.y * h);
        maxX = Math.max(maxX, p.x * w);
        maxY = Math.max(maxY, p.y * h);
      }
      const pad = Math.max(8, getObjectStrokeWidthPx(stroke, w));
      return {
        x: minX - pad,
        y: minY - pad,
        width: Math.max(1, maxX - minX + pad * 2),
        height: Math.max(1, maxY - minY + pad * 2),
      };
    }

    return null;
  }

  function unionBounds(boundsList) {
    const list = boundsList.filter(Boolean);
    if (!list.length) return null;
    const minX = Math.min(...list.map((b) => b.x));
    const minY = Math.min(...list.map((b) => b.y));
    const maxX = Math.max(...list.map((b) => b.x + b.width));
    const maxY = Math.max(...list.map((b) => b.y + b.height));
    return {
      x: minX,
      y: minY,
      width: Math.max(1, maxX - minX),
      height: Math.max(1, maxY - minY),
    };
  }

  function getSelectedObjects() {
    const ids = new Set(selectedObjectIds);
    return pageStrokes().filter((stroke) => ids.has(stroke.id));
  }

  // Axis-aligned box that actually contains the object as drawn: rotation and
  // flips happen around the object centre, so the stored (local) box is only
  // correct while the object is untransformed.
  function getDrawnObjectBounds(stroke, w, h) {
    const bounds = getObjectBounds(stroke, w, h);
    if (!bounds) return null;
    const rotation = (Number(stroke.rotation) || 0) * (Math.PI / 180);
    if (!rotation && !stroke.flipX && !stroke.flipY) return bounds;
    const cx = bounds.x + bounds.width / 2;
    const cy = bounds.y + bounds.height / 2;
    const cos = Math.abs(Math.cos(rotation));
    const sin = Math.abs(Math.sin(rotation));
    const hw = bounds.width / 2;
    const hh = bounds.height / 2;
    const rw = hw * cos + hh * sin;
    const rh = hw * sin + hh * cos;
    return { x: cx - rw, y: cy - rh, width: rw * 2, height: rh * 2 };
  }

  function getSelectionBounds(
    w = drawCanvas.clientWidth,
    h = drawCanvas.clientHeight,
  ) {
    return unionBounds(
      getSelectedObjects().map((stroke) =>
        getDrawnObjectBounds(stroke, w, h),
      ),
    );
  }

  function getSelectionIdsForObject(stroke, append = false) {
    if (!stroke) return [];
    if (stroke.groupId) {
      const groupIds = pageStrokes()
        .filter((item) => item.groupId === stroke.groupId)
        .map((item) => item.id);
      if (append) return [...new Set([...selectedObjectIds, ...groupIds])];
      return groupIds;
    }
    if (selectedObjectIds.length > 1 && selectedObjectIds.includes(stroke.id)) {
      return selectedObjectIds.filter((id) => id !== stroke.id);
    }
    if (!append) return [stroke.id];
    const exists = selectedObjectIds.includes(stroke.id);
    return exists
      ? selectedObjectIds.filter((id) => id !== stroke.id)
      : [...selectedObjectIds, stroke.id];
  }

  function findTopObjectAt(point, customThreshold) {
    const strokes = pageStrokes();
    const w = Math.max(1, drawCanvas.clientWidth);
    const h = Math.max(1, drawCanvas.clientHeight);
    const threshold = customThreshold || 24 / w;
    const candidates = [];

    for (let i = strokes.length - 1; i >= 0; i--) {
      const s = strokes[i];
      if (strokeHitTest(s, point, threshold)) {
        const b = getObjectBounds(s, w, h);
        const area = b ? b.width * b.height : Infinity;
        candidates.push({ stroke: s, zIndex: i, area });
      }
    }

    if (!candidates.length) return null;
    if (candidates.length === 1) return candidates[0].stroke;

    // Sort by smallest bounding area first if one object is significantly smaller (nested inside another box),
    // otherwise prefer top-most zIndex.
    candidates.sort((a, b) => {
      const areaRatio = a.area / Math.max(1, b.area);
      if (areaRatio < 0.65) return -1;
      if (areaRatio > 1.5) return 1;
      return b.zIndex - a.zIndex;
    });
    return candidates[0].stroke;
  }

  function selectObject(stroke, append = false) {
    if (stroke && currentTool !== "select" && typeof setTool === "function") {
      setTool("select");
    }
    selectedObjectIds = getSelectionIdsForObject(stroke, append);
    if (!selectedObjectIds.length) {
      closeObjectEditor();
      drawAnnotations();
      return;
    }
    drawAnnotations();
    // The floating Object Edit Toolbar must always accompany a live selection.
    openObjectEditor();
  }

  function isShapeOrLineTool(tool = currentTool) {
    return tool === "shape" || tool === "line" || tool === "compass";
  }

  function getTempSelectedShape() {
    if (!tempSelectedShape || !tempSelectedShape.id) return null;
    const match = pageStrokes().find((s) => s.id === tempSelectedShape.id);
    if (!match) {
      tempSelectedShape = null;
      return null;
    }
    tempSelectedShape = match;
    return match;
  }

  function isTempSelectionActive() {
    if (!isShapeOrLineTool()) return false;
    const shape = getTempSelectedShape();
    return Boolean(shape && selectedObjectIds.includes(shape.id));
  }

  function stopTempSelectCueLoop() {
    if (tempSelectCueRaf) {
      cancelAnimationFrame(tempSelectCueRaf);
      tempSelectCueRaf = 0;
    }
  }

  function stepTempSelectCue() {
    tempSelectCueRaf = 0;
    if (!isTempSelectionActive() || tempSelectPaused) return;
    drawAnnotations();
    if (isTempSelectionActive() && !tempSelectPaused) {
      tempSelectCueRaf = requestAnimationFrame(stepTempSelectCue);
    }
  }

  function pauseTempSelectTimer() {
    if (tempSelectTimer) {
      clearTimeout(tempSelectTimer);
      tempSelectTimer = null;
    }
    if (tempSelectExpiresAt > 0 && !tempSelectPaused) {
      tempSelectRemainingMs = Math.max(200, tempSelectExpiresAt - Date.now());
    }
    tempSelectPaused = true;
    stopTempSelectCueLoop();
    if (isTempSelectionActive()) drawAnnotations();
  }

  function startTempSelectTimer(durationMs = 5000) {
    if (tempSelectTimer) {
      clearTimeout(tempSelectTimer);
      tempSelectTimer = null;
    }
    stopTempSelectCueLoop();
    if (!isTempSelectionActive()) return;
    tempSelectPaused = false;
    tempSelectRemainingMs = durationMs;
    tempSelectExpiresAt = Date.now() + durationMs;
    tempSelectTimer = setTimeout(() => {
      tempSelectTimer = null;
      if (interactionMode === "idle" && isTempSelectionActive()) {
        clearTempSelection(true);
      }
    }, durationMs);
    tempSelectCueRaf = requestAnimationFrame(stepTempSelectCue);
  }

  function clearTempSelection(redraw = true) {
    if (tempSelectTimer) {
      clearTimeout(tempSelectTimer);
      tempSelectTimer = null;
    }
    stopTempSelectCueLoop();
    tempSelectExpiresAt = 0;
    tempSelectRemainingMs = 5000;
    tempSelectPaused = false;
    const hadTemp = Boolean(tempSelectedShape);
    const prevId = tempSelectedShape?.id;
    tempSelectedShape = null;
    if (interactionMode === "move" || interactionMode === "resize") {
      interactionMode = "idle";
    }
    if (hadTemp) {
      if (currentTool !== "select") {
        selectedObjectIds = [];
        selectionTransform = null;
        selectionPath = null;
        closeObjectEditor();
      } else if (prevId) {
        selectedObjectIds = selectedObjectIds.filter((id) => id !== prevId);
        if (!selectedObjectIds.length) closeObjectEditor();
      }
      if (redraw) drawAnnotations();
    }
  }

  function activateTempSelectionForShape(shape) {
    if (!shape || !shape.id || !isShapeOrLineTool()) return;
    clearTempSelection(false);
    tempSelectedShape = shape;
    selectedObjectIds = [shape.id];
    interactionMode = "idle";
    openObjectEditor();
    positionObjectEditor();
    startTempSelectTimer(5000);
    drawAnnotations();
  }

  function isPointOnTempSelectedShapeForMove(shape, point) {
    if (!shape || !point) return false;
    const viewW = Math.max(1, drawCanvas.clientWidth);
    const viewH = Math.max(1, drawCanvas.clientHeight);
    const tolPx = 13;
    const tolNorm = tolPx / Math.max(1, Math.min(viewW, viewH));

    // If the shape is filled (or an image/label), interior dragging moves it directly
    if (
      shape.kind === "image" ||
      hasObjectFill(shape) ||
      shape.label
    ) {
      const localPt = localizeErasePoint(shape, point, viewW, viewH);
      const b = getObjectBounds(shape, viewW, viewH);
      if (!b) return false;
      const pad = 6;
      const lx = localPt.x * viewW;
      const ly = localPt.y * viewH;
      return (
        lx >= b.x - pad &&
        lx <= b.x + b.width + pad &&
        ly >= b.y - pad &&
        ly <= b.y + b.height + pad
      );
    }

    // Hollow / unfilled shape: ONLY perimeter/stroke moves it so empty interior draws nested shapes!
    if (shape.start && shape.end) {
      const localPt = localizeErasePoint(shape, point, viewW, viewH);
      const px = localPt.x * viewW;
      const py = localPt.y * viewH;
      const r = normalizedRect(shape, viewW, viewH);
      const x1 = r.x;
      const y1 = r.y;
      const x2 = r.x + r.width;
      const y2 = r.y + r.height;
      const cx = (x1 + x2) / 2;
      const cy = (y1 + y2) / 2;
      const strokeTol = Math.max(tolPx, getObjectStrokeWidthPx(shape, viewW) * 0.7 + 8);
      const s = shape.shape;

      const distSegPx = (p, a, b) => {
        const dx = b.x - a.x;
        const dy = b.y - a.y;
        if (dx === 0 && dy === 0) return Math.hypot(p.x - a.x, p.y - a.y);
        const t = Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / (dx * dx + dy * dy)));
        return Math.hypot(p.x - (a.x + t * dx), p.y - (a.y + t * dy));
      };
      const nearPoly = (pts) => {
        for (let i = 0; i < pts.length; i++) {
          if (distSegPx({ x: px, y: py }, pts[i], pts[(i + 1) % pts.length]) <= strokeTol) {
            return true;
          }
        }
        return false;
      };

      if (shape.kind === "line" || s === "line" || s === "arrow") {
        return distSegPx({ x: px, y: py }, r.a, r.b) <= strokeTol;
      }
      if (s === "circle" || s === "ellipse") {
        const rx = Math.max(4, (s === "circle" ? Math.min(r.width, r.height) : r.width) / 2);
        const ry = Math.max(4, (s === "circle" ? Math.min(r.width, r.height) : r.height) / 2);
        const ecx = s === "circle" ? x1 + rx : cx;
        const ecy = s === "circle" ? y1 + ry : cy;
        const k = Math.hypot((px - ecx) / rx, (py - ecy) / ry);
        if (k < 0.01) return false;
        const approxEdgeDist = Math.abs(k - 1) * Math.hypot((px - ecx) / k, (py - ecy) / k);
        return approxEdgeDist <= strokeTol;
      }
      if (s === "triangle") {
        return nearPoly([
          { x: cx, y: y1 },
          { x: x2, y: y2 },
          { x: x1, y: y2 },
        ]);
      }
      if (s === "rightTriangle") {
        return nearPoly([
          { x: x1, y: y1 },
          { x: x2, y: y2 },
          { x: x1, y: y2 },
        ]);
      }
      if (s === "diamond" || s === "rhombus") {
        return nearPoly([
          { x: cx, y: y1 },
          { x: x2, y: cy },
          { x: cx, y: y2 },
          { x: x1, y: cy },
        ]);
      }
      if (s === "parallelogram") {
        const off = r.width * 0.22;
        return nearPoly([
          { x: x1 + off, y: y1 },
          { x: x2, y: y1 },
          { x: x2 - off, y: y2 },
          { x: x1, y: y2 },
        ]);
      }
      if (s === "trapezoid") {
        const off = r.width * 0.2;
        return nearPoly([
          { x: x1 + off, y: y1 },
          { x: x2 - off, y: y1 },
          { x: x2, y: y2 },
          { x: x1, y: y2 },
        ]);
      }
      if (s === "pentagon" || s === "polygon" || s === "hexagon" || s === "octagon") {
        const sides = s === "pentagon" ? 5 : s === "octagon" ? 8 : 6;
        const startA = s === "octagon" ? -Math.PI / 8 : -Math.PI / 2;
        const pts = [];
        for (let i = 0; i < sides; i++) {
          const a = startA + (i * Math.PI * 2) / sides;
          pts.push({ x: cx + Math.cos(a) * (r.width / 2), y: cy + Math.sin(a) * (r.height / 2) });
        }
        return nearPoly(pts);
      }
      if (s === "star") {
        const pts = [];
        for (let i = 0; i < 10; i++) {
          const a = -Math.PI / 2 + (i * Math.PI) / 5;
          const rx = (i % 2 === 0 ? 0.5 : 0.21) * r.width;
          const ry = (i % 2 === 0 ? 0.5 : 0.21) * r.height;
          pts.push({ x: cx + Math.cos(a) * rx, y: cy + Math.sin(a) * ry });
        }
        return nearPoly(pts);
      }
      if (s === "rectangle" || s === "square" || s === "roundedRect") {
        const rw = s === "square" ? Math.min(r.width, r.height) : r.width;
        const rh = s === "square" ? Math.min(r.width, r.height) : r.height;
        return nearPoly([
          { x: x1, y: y1 },
          { x: x1 + rw, y: y1 },
          { x: x1 + rw, y: y1 + rh },
          { x: x1, y: y1 + rh },
        ]);
      }
      // For complex 2D/3D shapes (heart/cross/cube/sphere/cylinder/cone/etc.) test perimeter band of rect
      const inOuter = px >= x1 - strokeTol && px <= x2 + strokeTol && py >= y1 - strokeTol && py <= y2 + strokeTol;
      const inInner = px >= x1 + strokeTol && px <= x2 - strokeTol && py >= y1 + strokeTol && py <= y2 - strokeTol;
      return inOuter && !inInner;
    }

    return strokeHitTest(shape, point, tolNorm);
  }

  function clearSelection(closeEditor = true) {
    clearTempSelection(false);
    selectedObjectIds = [];
    selectionTransform = null;
    selectionPath = null;
    if (closeEditor) closeObjectEditor();
    drawAnnotations();
  }

  function syncSelectionWithPage() {
    const ids = new Set(pageStrokes().map((stroke) => stroke.id));
    selectedObjectIds = selectedObjectIds.filter((id) => ids.has(id));
    if (tempSelectedShape && !ids.has(tempSelectedShape.id)) {
      clearTempSelection(false);
    }
    if (!selectedObjectIds.length) closeObjectEditor();
  }

  let activeAlignmentGuides = { v: null, h: null, angleText: "" };

  function getSelectionHandles(bounds) {
    if (!bounds) return {};
    const x1 = bounds.x;
    const y1 = bounds.y;
    const x2 = bounds.x + bounds.width;
    const y2 = bounds.y + bounds.height;
    const cx = bounds.x + bounds.width / 2;
    const cy = bounds.y + bounds.height / 2;
    return {
      nw: { x: x1, y: y1 },
      n: { x: cx, y: y1 },
      ne: { x: x2, y: y1 },
      e: { x: x2, y: cy },
      se: { x: x2, y: y2 },
      s: { x: cx, y: y2 },
      sw: { x: x1, y: y2 },
      w: { x: x1, y: cy },
      // Note 5 style: rotate handle at top-center, 28px above the 'n' handle
      rotate: { x: cx, y: y1 - 28 },
    };
  }

  function roundedCanvasRect(ctx, x, y, width, height, radius) {
    if (typeof ctx.roundRect === "function") {
      ctx.roundRect(x, y, width, height, radius);
      return;
    }
    const r = Math.min(radius, Math.abs(width) / 2, Math.abs(height) / 2);
    ctx.moveTo(x + r, y);
    ctx.lineTo(x + width - r, y);
    ctx.quadraticCurveTo(x + width, y, x + width, y + r);
    ctx.lineTo(x + width, y + height - r);
    ctx.quadraticCurveTo(x + width, y + height, x + width - r, y + height);
    ctx.lineTo(x + r, y + height);
    ctx.quadraticCurveTo(x, y + height, x, y + height - r);
    ctx.lineTo(x, y + r);
    ctx.quadraticCurveTo(x, y, x + r, y);
  }

  function rectsIntersect(a, b) {
    if (!a || !b) return false;
    return (
      a.x <= b.x + b.width &&
      a.x + a.width >= b.x &&
      a.y <= b.y + b.height &&
      a.y + a.height >= b.y
    );
  }

  function distToRect(px, py, rx, ry, rw, rh) {
    const cx = Math.max(Math.min(px, rx + rw), rx);
    const cy = Math.max(Math.min(py, ry + rh), ry);
    return Math.hypot(px - cx, py - cy);
  }

  function pointInPolygon(pt, polygon) {
    if (!polygon || polygon.length < 3) return false;
    let inside = false;
    for (let i = 0, j = polygon.length - 1; i < polygon.length; j = i++) {
      const xi = polygon[i].x, yi = polygon[i].y;
      const xj = polygon[j].x, yj = polygon[j].y;
      const intersect = ((yi > pt.y) !== (yj > pt.y)) &&
        (pt.x < ((xj - xi) * (pt.y - yi)) / ((yj - yi) || 1e-9) + xi);
      if (intersect) inside = !inside;
    }
    return inside;
  }

  function strokeIntersectsPathSegments(stroke, pathPoints, slashTol, w, h) {
    if (!pathPoints || pathPoints.length === 0) return false;
    if (pathPoints.length === 1) {
      return strokeHitTest(stroke, pathPoints[0], slashTol);
    }

    // Freehand ink / strokes with points
    if (stroke.points && stroke.points.length > 0) {
      const sPts = stroke.points;
      if (sPts.length === 1) {
        for (let i = 0; i < pathPoints.length - 1; i++) {
          if (distanceToSegment(sPts[0], pathPoints[i], pathPoints[i + 1]) <= slashTol) {
            return true;
          }
        }
        return false;
      }
      // Check each segment of the stroke against each segment of the path
      for (let i = 0; i < pathPoints.length - 1; i++) {
        const p1 = pathPoints[i];
        const p2 = pathPoints[i + 1];
        for (let j = 0; j < sPts.length - 1; j++) {
          const s1 = sPts[j];
          const s2 = sPts[j + 1];
          if (linesIntersect(p1, p2, s1, s2)) return true;
          if (
            distanceToSegment(s1, p1, p2) <= slashTol ||
            distanceToSegment(s2, p1, p2) <= slashTol ||
            distanceToSegment(p1, s1, s2) <= slashTol ||
            distanceToSegment(p2, s1, s2) <= slashTol
          ) {
            return true;
          }
        }
      }
      return false;
    }

    // Straight line or arrow
    if (
      (stroke.kind === "line" || stroke.shape === "line" || stroke.shape === "arrow") &&
      stroke.start && stroke.end
    ) {
      const s1 = stroke.start;
      const s2 = stroke.end;
      for (let i = 0; i < pathPoints.length - 1; i++) {
        const p1 = pathPoints[i];
        const p2 = pathPoints[i + 1];
        if (linesIntersect(p1, p2, s1, s2)) return true;
        if (
          distanceToSegment(s1, p1, p2) <= slashTol ||
          distanceToSegment(s2, p1, p2) <= slashTol ||
          distanceToSegment(p1, s1, s2) <= slashTol ||
          distanceToSegment(p2, s1, s2) <= slashTol
        ) {
          return true;
        }
      }
      return false;
    }

    // Shapes, Images, and Text: check tight intersection against core boundary
    const bounds = getObjectBounds(stroke, w, h);
    if (!bounds) return false;

    // Test each path segment against the object bounds / edges
    for (let i = 0; i < pathPoints.length - 1; i++) {
      const p1Px = { x: pathPoints[i].x * w, y: pathPoints[i].y * h };
      const p2Px = { x: pathPoints[i + 1].x * w, y: pathPoints[i + 1].y * h };
      if (segmentIntersectsPixelRect(p1Px, p2Px, bounds)) {
        return true;
      }
    }
    return false;
  }

  function getObjectsNearPath(pathPoints, tolerance, appendIds = []) {
    const ids = new Set(appendIds);
    if (!pathPoints || pathPoints.length === 0) return [...ids];

    const w = Math.max(1, drawCanvas.clientWidth);
    const h = Math.max(1, drawCanvas.clientHeight);
    // Note 5 slash mode: tighter tolerance for crossing strokes (4px in normalized coords)
    const slashTol = 4 / w;

    let pathMinX = Infinity,
      pathMinY = Infinity,
      pathMaxX = -Infinity,
      pathMaxY = -Infinity;
    for (let i = 0; i < pathPoints.length; i++) {
      const p = pathPoints[i];
      if (p.x < pathMinX) pathMinX = p.x;
      if (p.x > pathMaxX) pathMaxX = p.x;
      if (p.y < pathMinY) pathMinY = p.y;
      if (p.y > pathMaxY) pathMaxY = p.y;
    }
    const pathW = (pathMaxX - pathMinX) * w;
    const pathH = (pathMaxY - pathMinY) * h;
    const pathPixelRect = {
      x: pathMinX * w - 6,
      y: pathMinY * h - 6,
      width: pathW + 12,
      height: pathH + 12,
    };

    const addWithGroup = (stroke) => {
      if (stroke.groupId) {
        pageStrokes()
          .filter((item) => item.groupId === stroke.groupId)
          .forEach((item) => ids.add(item.id));
      } else {
        ids.add(stroke.id);
      }
    };

    const candidates = [];
    for (const stroke of pageStrokes()) {
      const bounds = getObjectBounds(stroke, w, h);
      if (!bounds) continue;

      // Fast O(1) bounding-box rejection: skip strokes nowhere near the lasso box
      if (!rectsIntersect(bounds, pathPixelRect)) continue;

      candidates.push({
        stroke,
        bounds,
        cx: (bounds.x + bounds.width / 2) / w,
        cy: (bounds.y + bounds.height / 2) / h,
      });
    }

    // MODE A: Closed Loop / Ghera Mode
    // Check if user drew a loop (length >= 8 and endpoints close <= 48px)
    // or if pointInPolygon contains 1 or more object centers
    const first = pathPoints[0];
    const last = pathPoints[pathPoints.length - 1];
    const loopGapPx = Math.hypot((last.x - first.x) * w, (last.y - first.y) * h);
    const isClosedLoop = pathPoints.length >= 8 && loopGapPx <= 48;

    const enclosed = candidates.filter(
      (c) => c.stroke && pointInPolygon({ x: c.cx, y: c.cy }, pathPoints),
    );

    if (isClosedLoop || enclosed.length > 0) {
      // Mode A: Strictly select ONLY objects whose center point { x: objCx, y: objCy }
      // is strictly inside pointInPolygon. Do not select neighboring outer strokes.
      enclosed.forEach((c) => addWithGroup(c.stroke));
      return [...ids];
    }

    // MODE B: Note 5 Quick Slash / Cross Line Mode
    // User drew an open line/slash over strokes.
    // Check tight intersection (4 / w tolerance) of selection path segments
    // with the stroke's actual points/segments or shape's core edges.
    for (const c of candidates) {
      if (strokeIntersectsPathSegments(c.stroke, pathPoints, slashTol, w, h)) {
        addWithGroup(c.stroke);
      }
    }
    return [...ids];
  }

  function drawSelectionPath(ctx, w, h) {
    if (
      !selectionPath ||
      !selectionPath.active ||
      selectionPath.points.length < 2
    )
      return;
    ctx.save();

    // Note 5 style: translucent fill when enough points to form a shape (>= 3)
    if (selectionPath.points.length >= 3) {
      ctx.beginPath();
      ctx.moveTo(selectionPath.points[0].x * w, selectionPath.points[0].y * h);
      for (let i = 1; i < selectionPath.points.length; i++) {
        ctx.lineTo(selectionPath.points[i].x * w, selectionPath.points[i].y * h);
      }
      ctx.closePath();
      ctx.fillStyle = "rgba(56, 189, 248, 0.08)";
      ctx.fill();
    }

    // Note 5 glowing white/cyan dashed trail
    ctx.beginPath();
    ctx.moveTo(selectionPath.points[0].x * w, selectionPath.points[0].y * h);
    for (let i = 1; i < selectionPath.points.length; i++) {
      ctx.lineTo(selectionPath.points[i].x * w, selectionPath.points[i].y * h);
    }
    ctx.strokeStyle = "#ffffff";
    ctx.lineWidth = 2.2;
    ctx.lineJoin = "round";
    ctx.lineCap = "round";
    ctx.setLineDash([6, 5]);
    ctx.shadowColor = "rgba(56, 189, 248, 0.85)";
    ctx.shadowBlur = 8;
    ctx.stroke();
    ctx.setLineDash([]);
    ctx.shadowColor = "transparent";
    ctx.shadowBlur = 0;
    ctx.restore();
  }

  function eraserBlockFromSize(size = 24) {
    const base = Math.max(18, Number(size) || 24);
    return {
      width: Math.round(base * 2.45),
      height: Math.round(base * 1.55),
    };
  }

  function eraserPixelRect(
    point,
    block = eraserBlockFromSize(),
    w = drawCanvas.clientWidth,
    h = drawCanvas.clientHeight,
  ) {
    const center = pointToPixel(point, w, h);
    return {
      x: center.x - block.width / 2,
      y: center.y - block.height / 2,
      width: block.width,
      height: block.height,
    };
  }

  function drawEraserPreview(ctx, w, h) {
    if (!eraserPreview) return;
    const rect = eraserPixelRect(
      eraserPreview.point,
      eraserPreview.block,
      w,
      h,
    );
    ctx.save();

    const radius = Math.min(rect.width, rect.height) / 2.5;

    // Shadow to ensure visibility on all backgrounds
    ctx.shadowColor = "rgba(0, 0, 0, 0.5)";
    ctx.shadowBlur = 10;
    ctx.shadowOffsetY = 3;

    // White body
    ctx.fillStyle = "#ffffff";
    ctx.beginPath();
    roundedCanvasRect(ctx, rect.x, rect.y, rect.width, rect.height, radius);
    ctx.fill();

    // Remove shadow for inner drawing
    ctx.shadowColor = "transparent";

    // Thin black border
    ctx.strokeStyle = "#111111";
    ctx.lineWidth = 1.5;
    ctx.stroke();

    // Diagonal black guide lines
    ctx.beginPath();
    const step = rect.width / 4;
    for (let i = 1; i <= 3; i++) {
      const lx = rect.x + i * step;
      ctx.moveTo(lx - rect.height * 0.15, rect.y + rect.height * 0.15);
      ctx.lineTo(lx + rect.height * 0.15, rect.y + rect.height * 0.85);
    }
    ctx.strokeStyle = "rgba(0, 0, 0, 0.6)";
    ctx.lineWidth = 1.2;
    ctx.stroke();

    ctx.restore();
  }

  function drawSelectionOverlay(ctx, w, h) {
    const objects = getSelectedObjects();
    if (!objects.length) return;
    const bounds = getSelectionBounds(w, h);
    if (!bounds) return;
    const pad = 8;
    const x = bounds.x - pad;
    const y = bounds.y - pad;
    const width = bounds.width + pad * 2;
    const height = bounds.height + pad * 2;
    const handles = getSelectionHandles({ x, y, width, height });

    const tempActive = isTempSelectionActive();
    let overlayAlpha = 1;
    let remainingFrac = 1;
    if (tempActive) {
      if (tempSelectPaused) {
        remainingFrac = Math.max(0, Math.min(1, tempSelectRemainingMs / 5000));
      } else if (tempSelectExpiresAt > 0) {
        const remainingMs = Math.max(0, tempSelectExpiresAt - Date.now());
        remainingFrac = Math.max(0, Math.min(1, remainingMs / 5000));
        if (remainingMs < 1000) {
          overlayAlpha = 0.3 + 0.7 * (remainingMs / 1000);
        }
      }
    }

    ctx.save();
    if (tempActive) {
      ctx.globalAlpha = overlayAlpha;
    }

    // 1. Smart Magnet Alignment Guides when moving
    if (activeAlignmentGuides.v !== null || activeAlignmentGuides.h !== null) {
      ctx.save();
      ctx.strokeStyle = "#38bdf8";
      ctx.lineWidth = 1.5;
      ctx.setLineDash([5, 5]);
      if (activeAlignmentGuides.v !== null) {
        ctx.beginPath();
        ctx.moveTo(activeAlignmentGuides.v, 0);
        ctx.lineTo(activeAlignmentGuides.v, h);
        ctx.stroke();
      }
      if (activeAlignmentGuides.h !== null) {
        ctx.beginPath();
        ctx.moveTo(0, activeAlignmentGuides.h);
        ctx.lineTo(w, activeAlignmentGuides.h);
        ctx.stroke();
      }
      ctx.restore();
    }

    // 2. Note 5 style crisp white/cyan dashed bounding box
    ctx.lineWidth = 1.6;
    ctx.strokeStyle = "rgba(255, 255, 255, 0.88)";
    ctx.setLineDash([6, 4]);
    ctx.strokeRect(x, y, width, height);
    ctx.setLineDash([]);

    // 2a. Subtle top countdown bar while temporary post-draw selection is active
    if (tempActive && width > 4 && remainingFrac > 0) {
      ctx.save();
      ctx.strokeStyle = tempSelectPaused
        ? "rgba(56, 189, 248, 0.95)"
        : "rgba(56, 189, 248, 0.82)";
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.moveTo(x, y);
      ctx.lineTo(x + width * remainingFrac, y);
      ctx.stroke();
      ctx.restore();
    }

    // 2b. Note 5 style: cyan dashed outline around each individual selected item in multi-selection
    if (objects.length > 1) {
      ctx.save();
      ctx.strokeStyle = "rgba(56, 189, 248, 0.65)";
      ctx.lineWidth = 1.2;
      ctx.setLineDash([4, 3]);
      for (const obj of objects) {
        const ob = getDrawnObjectBounds(obj, w, h);
        if (!ob) continue;
        const opad = 4;
        ctx.strokeRect(
          ob.x - opad,
          ob.y - opad,
          ob.width + opad * 2,
          ob.height + opad * 2,
        );
      }
      ctx.restore();
    }

    // 3. Note 5 style: 8 clean white circular handles at all 4 corners and 4 mid-sides
    // Corner handles (nw, ne, se, sw) — radius 6
    ["nw", "ne", "se", "sw"].forEach((c) => {
      const pt = handles[c];
      if (!pt) return;
      ctx.beginPath();
      ctx.fillStyle = "#ffffff";
      ctx.strokeStyle = "#0284c7";
      ctx.lineWidth = 2;
      ctx.arc(pt.x, pt.y, 6, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
    });

    // 4. Mid-side handles (n, e, s, w) — radius 6, same white fill + dark blue border
    ["n", "e", "s", "w"].forEach((side) => {
      const pt = handles[side];
      if (!pt) return;
      ctx.beginPath();
      ctx.fillStyle = "#ffffff";
      ctx.strokeStyle = "#0284c7";
      ctx.lineWidth = 2;
      ctx.arc(pt.x, pt.y, 6, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
    });

    // 5. Note 5 style: Top-Center Green/Teal Circular Rotate Knob with vertical stem
    if (handles.rotate) {
      const rx = handles.rotate.x;
      const ry = handles.rotate.y;
      // n handle top-center position
      const nPt = handles.n;

      // Vertical stem line from n handle up to rotate knob
      ctx.beginPath();
      ctx.strokeStyle = "rgba(56, 189, 248, 0.55)";
      ctx.lineWidth = 1.5;
      ctx.setLineDash([2, 2]);
      ctx.moveTo(nPt ? nPt.x : rx, nPt ? nPt.y : y);
      ctx.lineTo(rx, ry);
      ctx.stroke();
      ctx.setLineDash([]);

      // Note 5 green/teal rotate knob
      ctx.beginPath();
      ctx.fillStyle = "#10b981";
      ctx.strokeStyle = "#ffffff";
      ctx.lineWidth = 2;
      ctx.arc(rx, ry, 11, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();

      // White rotate arrow icon inside the knob
      ctx.beginPath();
      ctx.strokeStyle = "#ffffff";
      ctx.lineWidth = 2;
      ctx.arc(rx, ry, 5.5, -Math.PI * 0.75, Math.PI * 0.65);
      ctx.stroke();

      // White arrowhead on the rotation icon
      ctx.beginPath();
      ctx.fillStyle = "#ffffff";
      ctx.moveTo(rx + 5.5, ry + 1.8);
      ctx.lineTo(rx + 2.0, ry + 5.5);
      ctx.lineTo(rx + 7.0, ry + 6.0);
      ctx.closePath();
      ctx.fill();
    }

    // 6. Live Angle HUD Badge when rotating
    if (activeAlignmentGuides.angleText && handles.rotate) {
      const badgeText = activeAlignmentGuides.angleText;
      ctx.font = "800 12px 'Plus Jakarta Sans', Arial, sans-serif";
      const tw = ctx.measureText(badgeText).width + 16;
      const bx = handles.rotate.x - tw / 2;
      const by = Math.max(8, handles.rotate.y - 36);
      ctx.fillStyle = "rgba(15, 23, 42, 0.94)";
      ctx.strokeStyle = "#38bdf8";
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      roundedCanvasRect(ctx, bx, by, tw, 22, 6);
      ctx.fill();
      ctx.stroke();
      ctx.fillStyle = "#f8fafc";
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.fillText(badgeText, handles.rotate.x, by + 11);
    }

    ctx.restore();
  }

  function selectionHandleAt(point) {
    const bounds = getSelectionBounds();
    if (!bounds) return "";
    const expanded = {
      x: bounds.x - 8,
      y: bounds.y - 8,
      width: bounds.width + 16,
      height: bounds.height + 16,
    };
    const handles = getSelectionHandles(expanded);
    const px = point.x * drawCanvas.clientWidth;
    const py = point.y * drawCanvas.clientHeight;
    // Responsive, touch-friendly hit areas: 22px radius for corners/sides, 26px for rotation badge
    for (const [name, handle] of Object.entries(handles)) {
      const radius = name === "rotate" ? 26 : 22;
      if (Math.hypot(px - handle.x, py - handle.y) <= radius) return name;
    }
    return "";
  }

  function selectionMoveTargetAt(point) {
    if (!selectedObjectIds.length) return false;
    const bounds = getSelectionBounds();
    if (!bounds) return false;
    const px = point.x * drawCanvas.clientWidth;
    const py = point.y * drawCanvas.clientHeight;
    return pointInPixelRect({ x: px, y: py }, inflatePixelRect(bounds, 10));
  }

  function applyObjectTransform(ctx, stroke, w, h) {
    const rotation = Number(stroke.rotation) || 0;
    const flipX = stroke.flipX ? -1 : 1;
    const flipY = stroke.flipY ? -1 : 1;
    if (!rotation && flipX === 1 && flipY === 1) return;
    const bounds = getObjectBounds(stroke, w, h);
    if (!bounds) return;
    const cx = bounds.x + bounds.width / 2;
    const cy = bounds.y + bounds.height / 2;
    ctx.translate(cx, cy);
    if (rotation) ctx.rotate((rotation * Math.PI) / 180);
    ctx.scale(flipX, flipY);
    ctx.translate(-cx, -cy);
  }

  function drawObjectLabel(ctx, stroke, w, h) {
    const text = stroke.label || "";
    if (!text) return;
    const bounds = getObjectBounds(stroke, w, h);
    if (!bounds) return;
    const size = Math.max(10, (stroke.labelSizeRatio || 0.018) * w);
    ctx.save();
    ctx.globalAlpha = stroke.opacity ?? 1;
    ctx.fillStyle = stroke.labelColor || getObjectStrokeColor(stroke);
    ctx.font = `${stroke.labelItalic ? "italic " : ""}${stroke.labelBold ? "900 " : "800 "}${size}px "Plus Jakarta Sans", Arial, sans-serif`;
    ctx.textBaseline = "middle";
    ctx.textAlign = stroke.labelAlign || "center";
    const x =
      stroke.labelAlign === "left"
        ? bounds.x + 10
        : stroke.labelAlign === "right"
          ? bounds.x + bounds.width - 10
          : bounds.x + bounds.width / 2;
    const lines = String(text).split(/\n/);
    const startY =
      bounds.y + bounds.height / 2 - ((lines.length - 1) * size * 1.2) / 2;
    lines.forEach((line, index) => {
      ctx.fillText(line, x, startY + index * size * 1.2);
    });
    ctx.restore();
  }

  function drawRegularPolygon(
    ctx,
    cx,
    cy,
    rx,
    ry,
    sides,
    startAngle = -Math.PI / 2,
    fill = false,
  ) {
    const pts = [];
    for (let i = 0; i < sides; i++) {
      const a = startAngle + (i * 2 * Math.PI) / sides;
      pts.push({ x: cx + Math.cos(a) * rx, y: cy + Math.sin(a) * ry });
    }
    drawPolygon(ctx, pts, fill);
  }

  function drawShapeAnnotation(ctx, stroke, w, h) {
    if (!stroke.start || !stroke.end) return;
    const rect = normalizedRect(stroke, w, h);
    const fill = hasObjectFill(stroke);
    const cx = rect.x + rect.width / 2;
    const cy = rect.y + rect.height / 2;

    ctx.save();
    applyObjectTransform(ctx, stroke, w, h);
    setupDraftStroke(ctx, stroke, w);

    const s = stroke.shape;
    if (s === "line") {
      drawLinePath(ctx, rect.a, rect.b);
    } else if (s === "arrow") {
      drawArrowPath(ctx, rect.a, rect.b, ctx.lineWidth);
    } else if (s === "rectangle" || s === "square") {
      const rw =
        s === "square" ? Math.min(rect.width, rect.height) : rect.width;
      const rh =
        s === "square" ? Math.min(rect.width, rect.height) : rect.height;
      if (fill) ctx.fillRect(rect.x, rect.y, rw, rh);
      ctx.strokeRect(rect.x, rect.y, rw, rh);
    } else if (s === "roundedRect") {
      const r = Math.min(22, rect.width * 0.22, rect.height * 0.22);
      ctx.beginPath();
      roundedCanvasRect(ctx, rect.x, rect.y, rect.width, rect.height, r);
      if (fill) ctx.fill();
      ctx.stroke();
    } else if (s === "ellipse" || s === "circle") {
      const rx =
        (s === "circle" ? Math.min(rect.width, rect.height) : rect.width) / 2;
      const ry =
        (s === "circle" ? Math.min(rect.width, rect.height) : rect.height) / 2;
      ctx.beginPath();
      ctx.ellipse(
        rect.x + rx,
        rect.y + ry,
        Math.max(1, rx),
        Math.max(1, ry),
        0,
        0,
        Math.PI * 2,
      );
      if (fill) ctx.fill();
      ctx.stroke();
    } else if (s === "triangle") {
      drawPolygon(
        ctx,
        [
          { x: cx, y: rect.y },
          { x: rect.x + rect.width, y: rect.y + rect.height },
          { x: rect.x, y: rect.y + rect.height },
        ],
        fill,
      );
    } else if (s === "rightTriangle") {
      drawPolygon(
        ctx,
        [
          { x: rect.x, y: rect.y },
          { x: rect.x + rect.width, y: rect.y + rect.height },
          { x: rect.x, y: rect.y + rect.height },
        ],
        fill,
      );
    } else if (s === "diamond" || s === "rhombus") {
      drawPolygon(
        ctx,
        [
          { x: cx, y: rect.y },
          { x: rect.x + rect.width, y: cy },
          { x: cx, y: rect.y + rect.height },
          { x: rect.x, y: cy },
        ],
        fill,
      );
    } else if (s === "parallelogram") {
      const off = rect.width * 0.22;
      drawPolygon(
        ctx,
        [
          { x: rect.x + off, y: rect.y },
          { x: rect.x + rect.width, y: rect.y },
          { x: rect.x + rect.width - off, y: rect.y + rect.height },
          { x: rect.x, y: rect.y + rect.height },
        ],
        fill,
      );
    } else if (s === "trapezoid") {
      const off = rect.width * 0.2;
      drawPolygon(
        ctx,
        [
          { x: rect.x + off, y: rect.y },
          { x: rect.x + rect.width - off, y: rect.y },
          { x: rect.x + rect.width, y: rect.y + rect.height },
          { x: rect.x, y: rect.y + rect.height },
        ],
        fill,
      );
    } else if (s === "pentagon") {
      drawRegularPolygon(
        ctx,
        cx,
        cy,
        rect.width / 2,
        rect.height / 2,
        5,
        -Math.PI / 2,
        fill,
      );
    } else if (s === "polygon" || s === "hexagon") {
      drawRegularPolygon(
        ctx,
        cx,
        cy,
        rect.width / 2,
        rect.height / 2,
        6,
        -Math.PI / 2,
        fill,
      );
    } else if (s === "octagon") {
      drawRegularPolygon(
        ctx,
        cx,
        cy,
        rect.width / 2,
        rect.height / 2,
        8,
        -Math.PI / 8,
        fill,
      );
    } else if (s === "star") {
      const pts = [];
      const outerX = rect.width / 2;
      const outerY = rect.height / 2;
      const innerX = outerX * 0.42;
      const innerY = outerY * 0.42;
      for (let i = 0; i < 10; i++) {
        const a = -Math.PI / 2 + (i * Math.PI) / 5;
        const rx = i % 2 === 0 ? outerX : innerX;
        const ry = i % 2 === 0 ? outerY : innerY;
        pts.push({ x: cx + Math.cos(a) * rx, y: cy + Math.sin(a) * ry });
      }
      drawPolygon(ctx, pts, fill);
    } else if (s === "heart") {
      const x = rect.x,
        y = rect.y,
        rw = rect.width,
        rh = rect.height;
      ctx.beginPath();
      ctx.moveTo(cx, y + rh * 0.28);
      ctx.bezierCurveTo(cx, y, x, y, x, y + rh * 0.38);
      ctx.bezierCurveTo(x, y + rh * 0.68, cx, y + rh * 0.86, cx, y + rh);
      ctx.bezierCurveTo(
        cx,
        y + rh * 0.86,
        x + rw,
        y + rh * 0.68,
        x + rw,
        y + rh * 0.38,
      );
      ctx.bezierCurveTo(x + rw, y, cx, y, cx, y + rh * 0.28);
      ctx.closePath();
      if (fill) ctx.fill();
      ctx.stroke();
    } else if (s === "cross") {
      const x = rect.x,
        y = rect.y,
        rw = rect.width,
        rh = rect.height;
      const tx = rw * 0.33,
        ty = rh * 0.33;
      drawPolygon(
        ctx,
        [
          { x: x + tx, y: y },
          { x: x + rw - tx, y: y },
          { x: x + rw - tx, y: y + ty },
          { x: x + rw, y: y + ty },
          { x: x + rw, y: y + rh - ty },
          { x: x + rw - tx, y: y + rh - ty },
          { x: x + rw - tx, y: y + rh },
          { x: x + tx, y: y + rh },
          { x: x + tx, y: y + rh - ty },
          { x: x, y: y + rh - ty },
          { x: x, y: y + ty },
          { x: x + tx, y: y + ty },
        ],
        fill,
      );
    } else {
      drawIsometricShape(ctx, s, rect, fill);
    }

    drawObjectLabel(ctx, stroke, w, h);
    ctx.restore();
  }

  function drawLineAnnotation(ctx, stroke, w, h) {
    if (!stroke.start || !stroke.end) return;
    const a = pointToCanvas(stroke.start, w, h);
    const b = pointToCanvas(stroke.end, w, h);

    ctx.save();
    applyObjectTransform(ctx, stroke, w, h);
    setupDraftStroke(ctx, stroke, w);

    const style = stroke.lineStyle || "straight";
    const lw = ctx.lineWidth;

    if (
      style === "dashed" ||
      style === "dashed-arrow" ||
      style === "dashed-double-arrow"
    ) {
      ctx.setLineDash([Math.max(10, lw * 3.2), Math.max(7, lw * 2.2)]);
    } else if (
      style === "dotted" ||
      style === "dotted-arrow" ||
      style === "dotted-double-arrow"
    ) {
      ctx.setLineDash([1, Math.max(6, lw * 2.3)]);
      ctx.lineCap = "round";
    } else {
      ctx.setLineDash([]);
    }

    if (style === "connector" || style === "curved-arrow") {
      const midX = (a.x + b.x) / 2;
      ctx.beginPath();
      ctx.moveTo(a.x, a.y);
      ctx.bezierCurveTo(midX, a.y, midX, b.y, b.x, b.y);
      ctx.stroke();
    } else if (style === "elbow" || style === "elbow-arrow") {
      const midX = (a.x + b.x) / 2;
      ctx.beginPath();
      ctx.moveTo(a.x, a.y);
      ctx.lineTo(midX, a.y);
      ctx.lineTo(midX, b.y);
      ctx.lineTo(b.x, b.y);
      ctx.stroke();
    } else {
      drawLinePath(ctx, a, b);
    }

    ctx.setLineDash([]);

    const hasStartArrow =
      stroke.arrowStart ||
      style === "double-arrow" ||
      style === "dotted-double-arrow" ||
      style === "dashed-double-arrow";

    const hasEndArrow =
      stroke.arrowEnd ||
      style === "arrow" ||
      style === "double-arrow" ||
      style === "dotted-arrow" ||
      style === "dotted-double-arrow" ||
      style === "dashed-arrow" ||
      style === "dashed-double-arrow" ||
      style === "curved-arrow" ||
      style === "elbow-arrow";

    if (hasStartArrow) drawArrowHead(ctx, b, a, lw);
    if (hasEndArrow) {
      if (style === "elbow" || style === "elbow-arrow") {
        drawArrowHead(ctx, { x: (a.x + b.x) / 2, y: b.y }, b, lw);
      } else {
        drawArrowHead(ctx, a, b, lw);
      }
    }

    if (style === "dimension") {
      const angle = Math.atan2(b.y - a.y, b.x - a.x);
      const perp = angle + Math.PI / 2;
      const tick = Math.max(10, lw * 3.2);
      ctx.beginPath();
      ctx.moveTo(a.x - Math.cos(perp) * tick, a.y - Math.sin(perp) * tick);
      ctx.lineTo(a.x + Math.cos(perp) * tick, a.y + Math.sin(perp) * tick);
      ctx.moveTo(b.x - Math.cos(perp) * tick, b.y - Math.sin(perp) * tick);
      ctx.lineTo(b.x + Math.cos(perp) * tick, b.y + Math.sin(perp) * tick);
      ctx.stroke();
    }

    drawObjectLabel(ctx, stroke, w, h);
    ctx.restore();
  }

  function cssLuminance(color) {
    if (typeof color !== "string") return null;
    const value = color.trim();
    if (value === "transparent" || value === "none") return null;
    let m = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(value);
    if (m) {
      const hex = m[1];
      const parts =
        hex.length === 3
          ? [hex[0] + hex[0], hex[1] + hex[1], hex[2] + hex[2]]
          : [hex.slice(0, 2), hex.slice(2, 4), hex.slice(4, 6)];
      return (
        (0.2126 * parseInt(parts[0], 16) +
          0.7152 * parseInt(parts[1], 16) +
          0.0722 * parseInt(parts[2], 16)) /
        255
      );
    }
    m = /rgba?\(([^)]+)\)/i.exec(value);
    if (m) {
      const n = m[1].split(",").map((p) => parseFloat(p));
      if (n.length >= 3 && n.every((v) => Number.isFinite(v))) {
        if (n.length >= 4 && n[3] === 0) return null;
        return (0.2126 * n[0] + 0.7152 * n[1] + 0.0722 * n[2]) / 255;
      }
    }
    return null;
  }

  // Live ink layers are transparent, so the backdrop a text object sits on has to
  // be read from the layer below it (the page canvas on the board, and the
  // destination canvas itself while exporting or drawing a thumbnail, where the
  // page is already painted).
  function textBackdropLuminance(ctx, stroke) {
    // Normalised footprint, mirroring the text branch of getObjectBounds.
    const ratio = stroke.sizeRatio || 0.025;
    const lines = String(stroke.text || "").split(/\n/);
    const longest = lines.reduce((max, line) => Math.max(max, line.length), 1);
    const bw = Math.max(ratio * 2.2, longest * ratio * 0.58);
    const bh = Math.max(ratio * 1.35, lines.length * ratio * 1.28);

    // The destination canvas carries the page while exporting or rendering a
    // thumbnail; on the live board the ink layers are transparent, so fall
    // through to the page canvas underneath them.
    const sample = (src) => {
      if (!src || !src.width || !src.height) return null;
      const x = Math.max(0, Math.floor((stroke.x || 0) * src.width));
      const y = Math.max(0, Math.floor((stroke.y || 0) * src.height));
      const w = Math.ceil(bw * src.width);
      const h = Math.ceil(bh * src.height);
      if (w < 2 || h < 2 || x >= src.width || y >= src.height) return null;
      try {
        const data = src
          .getContext("2d")
          .getImageData(
            x,
            y,
            Math.min(w, src.width - x),
            Math.min(h, src.height - y),
          ).data;
        const stride = Math.max(
          1,
          Math.floor(Math.sqrt((data.length / 4) / 500)),
        );
        let sum = 0;
        let count = 0;
        for (let i = 3; i < data.length; i += 4 * stride) {
          if (data[i] < 24) continue;
          const o = i - 3;
          sum +=
            (0.2126 * data[o] + 0.7152 * data[o + 1] + 0.0722 * data[o + 2]) /
            255;
          count++;
        }
        return count >= 8 ? sum / count : null;
      } catch {
        return null;
      }
    };

    return sample(ctx.canvas) || sample(pdfCanvas);
  }

  function drawTextAnnotation(ctx, stroke, w, h) {
    if (!stroke.text) return;
    ctx.save();
    applyObjectTransform(ctx, stroke, w, h);
    const size = Math.max(10, (stroke.sizeRatio || 0.025) * w);

    let textColor = stroke.textColor || stroke.color;
    const backdrop = textBackdropLuminance(ctx, stroke);
    if (backdrop != null) {
      // Only override when the chosen colour would actually disappear into the
      // slide; a deliberate colour the user can still read is left alone.
      const ink = cssLuminance(textColor);
      if (ink == null || Math.abs(ink - backdrop) < 0.28) {
        textColor = backdrop > 0.5 ? "#111827" : "#f8fafc";
      }
    } else if (
      !textColor ||
      textColor === "#111827" ||
      textColor === "#000000" ||
      textColor === "#000"
    ) {
      textColor = "#f8fafc";
    }

    ctx.fillStyle = textColor;
    ctx.globalAlpha = stroke.opacity ?? 1;
    ctx.font = `${stroke.italic ? "italic " : ""}${stroke.bold ? "900 " : "700 "}${size}px "Plus Jakarta Sans", -apple-system, BlinkMacSystemFont, Arial, sans-serif`;
    ctx.textBaseline = "top";
    ctx.textAlign = stroke.textAlign || "left";

    const lines = String(stroke.text).split(/\n/);
    const x = stroke.x * w;
    let y = stroke.y * h;
    for (const line of lines) {
      ctx.fillText(line, x, y);
      y += size * 1.28;
    }
    ctx.restore();
  }

  function drawLinePath(ctx, a, b) {
    ctx.beginPath();
    ctx.moveTo(a.x, a.y);
    ctx.lineTo(b.x, b.y);
    ctx.stroke();
  }

  function drawArrowPath(ctx, a, b, lineWidth) {
    drawLinePath(ctx, a, b);
    drawArrowHead(ctx, a, b, lineWidth);
  }

  function drawArrowHead(ctx, a, b, lineWidth) {
    const angle = Math.atan2(b.y - a.y, b.x - a.x);
    const head = Math.max(12, lineWidth * 4.5);
    ctx.beginPath();
    ctx.moveTo(b.x, b.y);
    ctx.lineTo(
      b.x - head * Math.cos(angle - Math.PI / 6),
      b.y - head * Math.sin(angle - Math.PI / 6),
    );
    ctx.moveTo(b.x, b.y);
    ctx.lineTo(
      b.x - head * Math.cos(angle + Math.PI / 6),
      b.y - head * Math.sin(angle + Math.PI / 6),
    );
    ctx.stroke();
  }

  function drawPolygon(ctx, points, fill = false) {
    if (!points.length) return;
    ctx.beginPath();
    ctx.moveTo(points[0].x, points[0].y);
    for (let i = 1; i < points.length; i++)
      ctx.lineTo(points[i].x, points[i].y);
    ctx.closePath();
    if (fill) ctx.fill();
    ctx.stroke();
  }

  function drawIsometricShape(ctx, shape, rect, fill = false) {
    const x = rect.x;
    const y = rect.y;
    const w = Math.max(8, rect.width);
    const h = Math.max(8, rect.height);
    const cx = x + w / 2;
    const cy = y + h / 2;

    if (shape === "cube" || shape === "cuboid") {
      const ox = w * (shape === "cuboid" ? 0.18 : 0.25);
      const oy = h * 0.22;
      const fw = w - ox;
      const fh = h - oy;
      if (fill) {
        drawPolygon(
          ctx,
          [
            { x, y: y + oy },
            { x: x + ox, y },
            { x: x + w, y },
            { x: x + fw, y: y + oy },
          ],
          true,
        );
        drawPolygon(
          ctx,
          [
            { x: x + fw, y: y + oy },
            { x: x + w, y },
            { x: x + w, y: y + fh },
            { x: x + fw, y: y + h },
          ],
          true,
        );
        ctx.fillRect(x, y + oy, fw, fh);
      }
      ctx.strokeRect(x, y + oy, fw, fh);
      ctx.strokeRect(x + ox, y, fw, fh);
      drawLinePath(ctx, { x, y: y + oy }, { x: x + ox, y });
      drawLinePath(ctx, { x: x + fw, y: y + oy }, { x: x + w, y });
      drawLinePath(ctx, { x: x + fw, y: y + h }, { x: x + w, y: y + fh });
      drawLinePath(ctx, { x, y: y + h }, { x: x + ox, y: y + fh });
    } else if (shape === "sphere") {
      const rx = w / 2,
        ry = h / 2;
      ctx.beginPath();
      ctx.ellipse(cx, cy, rx, ry, 0, 0, Math.PI * 2);
      if (fill) ctx.fill();
      ctx.stroke();
      ctx.beginPath();
      ctx.ellipse(cx, cy, rx * 0.38, ry, 0, 0, Math.PI * 2);
      ctx.stroke();
      ctx.beginPath();
      ctx.ellipse(cx, cy, rx, ry * 0.28, 0, 0, Math.PI * 2);
      ctx.stroke();
    } else if (shape === "hemisphere") {
      const rx = w / 2;
      const baseY = y + h * 0.78;
      const ryBase = h * 0.18;
      ctx.beginPath();
      ctx.ellipse(cx, baseY, rx, baseY - y, 0, Math.PI, 0, false);
      if (fill) ctx.fill();
      ctx.stroke();
      ctx.beginPath();
      ctx.ellipse(cx, baseY, rx, ryBase, 0, 0, Math.PI * 2);
      if (fill) ctx.fill();
      ctx.stroke();
    } else if (shape === "cylinder") {
      const ry = h * 0.16;
      if (fill) {
        ctx.beginPath();
        ctx.moveTo(x, y + ry);
        ctx.lineTo(x + w, y + ry);
        ctx.lineTo(x + w, y + h - ry);
        ctx.ellipse(cx, y + h - ry, w / 2, ry, 0, 0, Math.PI, false);
        ctx.closePath();
        ctx.fill();
        ctx.beginPath();
        ctx.ellipse(cx, y + ry, w / 2, ry, 0, 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.beginPath();
      ctx.ellipse(cx, y + ry, w / 2, ry, 0, 0, Math.PI * 2);
      ctx.stroke();
      ctx.beginPath();
      ctx.ellipse(cx, y + h - ry, w / 2, ry, 0, 0, Math.PI * 2);
      ctx.stroke();
      drawLinePath(ctx, { x, y: y + ry }, { x, y: y + h - ry });
      drawLinePath(ctx, { x: x + w, y: y + ry }, { x: x + w, y: y + h - ry });
    } else if (shape === "cone") {
      const ry = h * 0.16;
      const baseY = y + h - ry;
      const apex = { x: cx, y };
      if (fill) {
        ctx.beginPath();
        ctx.moveTo(apex.x, apex.y);
        ctx.lineTo(x + w, baseY);
        ctx.ellipse(cx, baseY, w / 2, ry, 0, 0, Math.PI, false);
        ctx.closePath();
        ctx.fill();
      }
      drawLinePath(ctx, apex, { x, y: baseY });
      drawLinePath(ctx, apex, { x: x + w, y: baseY });
      ctx.beginPath();
      ctx.ellipse(cx, baseY, w / 2, ry, 0, 0, Math.PI * 2);
      if (fill) ctx.fill();
      ctx.stroke();
    } else if (shape === "frustum") {
      const topW = w * 0.28,
        topRy = h * 0.1,
        botRy = h * 0.16;
      const topY = y + topRy,
        botY = y + h - botRy;
      if (fill) {
        drawPolygon(
          ctx,
          [
            { x: cx - topW, y: topY },
            { x: cx + topW, y: topY },
            { x: x + w, y: botY },
            { x, y: botY },
          ],
          true,
        );
      }
      drawLinePath(ctx, { x: cx - topW, y: topY }, { x, y: botY });
      drawLinePath(ctx, { x: cx + topW, y: topY }, { x: x + w, y: botY });
      ctx.beginPath();
      ctx.ellipse(cx, botY, w / 2, botRy, 0, 0, Math.PI * 2);
      if (fill) ctx.fill();
      ctx.stroke();
      ctx.beginPath();
      ctx.ellipse(cx, topY, topW, topRy, 0, 0, Math.PI * 2);
      if (fill) ctx.fill();
      ctx.stroke();
    } else if (shape === "pyramid") {
      const apex = { x: cx, y };
      const pL = { x: x + w * 0.08, y: y + h * 0.78 };
      const pF = { x: x + w * 0.54, y: y + h };
      const pR = { x: x + w * 0.96, y: y + h * 0.74 };
      const pB = { x: x + w * 0.44, y: y + h * 0.56 };
      if (fill) {
        drawPolygon(ctx, [apex, pL, pF], true);
        drawPolygon(ctx, [apex, pF, pR], true);
      }
      drawPolygon(ctx, [pL, pF, pR, pB], fill);
      for (const p of [pL, pF, pR, pB]) drawLinePath(ctx, apex, p);
    } else if (shape === "tetrahedron") {
      const apex = { x: cx, y };
      const bL = { x, y: y + h * 0.82 };
      const bR = { x: x + w, y: y + h * 0.78 };
      const bF = { x: cx + w * 0.06, y: y + h };
      drawPolygon(ctx, [apex, bL, bF], fill);
      drawPolygon(ctx, [apex, bF, bR], fill);
      drawLinePath(ctx, bL, bR);
    } else if (shape === "prism") {
      const ox = w * 0.22,
        oy = h * 0.2;
      const fTop = { x: x + (w - ox) / 2, y: y + oy };
      const fBL = { x, y: y + h };
      const fBR = { x: x + w - ox, y: y + h };
      const bTop = { x: fTop.x + ox, y };
      const bBL = { x: x + ox, y: y + h - oy };
      const bBR = { x: x + w, y: y + h - oy };
      if (fill) drawPolygon(ctx, [fTop, bTop, bBR, fBR], true);
      drawPolygon(ctx, [bTop, bBL, bBR], fill);
      drawPolygon(ctx, [fTop, fBL, fBR], fill);
      drawLinePath(ctx, fTop, bTop);
      drawLinePath(ctx, fBL, bBL);
      drawLinePath(ctx, fBR, bBR);
    } else if (shape === "hexPrism") {
      const ry = h * 0.18;
      const topPts = [],
        botPts = [];
      for (let i = 0; i < 6; i++) {
        const a = (i * Math.PI) / 3;
        topPts.push({
          x: cx + Math.cos(a) * (w / 2),
          y: y + ry + Math.sin(a) * ry,
        });
        botPts.push({
          x: cx + Math.cos(a) * (w / 2),
          y: y + h - ry + Math.sin(a) * ry,
        });
      }
      if (fill)
        drawPolygon(
          ctx,
          [
            topPts[0],
            topPts[1],
            topPts[2],
            topPts[3],
            botPts[3],
            botPts[2],
            botPts[1],
            botPts[0],
          ],
          true,
        );
      drawPolygon(ctx, botPts, fill);
      drawPolygon(ctx, topPts, fill);
      for (let i = 0; i < 6; i++) drawLinePath(ctx, topPts[i], botPts[i]);
    } else if (shape === "octahedron") {
      const top = { x: cx, y },
        bot = { x: cx, y: y + h };
      const mL = { x, y: cy },
        mR = { x: x + w, y: cy };
      const mF = { x: cx + w * 0.08, y: cy + h * 0.12 };
      const mB = { x: cx - w * 0.08, y: cy - h * 0.12 };
      if (fill) {
        drawPolygon(ctx, [top, mL, mF], true);
        drawPolygon(ctx, [top, mF, mR], true);
        drawPolygon(ctx, [bot, mL, mF], true);
        drawPolygon(ctx, [bot, mF, mR], true);
      }
      drawPolygon(ctx, [mL, mF, mR, mB], false);
      for (const p of [mL, mF, mR, mB]) {
        drawLinePath(ctx, top, p);
        drawLinePath(ctx, bot, p);
      }
    }
  }

  function stepLaserAnimation() {
    if (laserTrail.length > 0) {
      const now = Date.now();
      laserTrail = laserTrail.filter((pt) => now - pt.time < laserTime);
      drawAnnotations();
      if (laserTrail.length > 0) {
        laserTrailRafId = requestAnimationFrame(stepLaserAnimation);
      } else {
        laserTrailRafId = null;
      }
    } else {
      laserTrailRafId = null;
    }
  }

  function drawLaser(w, h) {
    if (!laserTrail.length) return;
    const now = Date.now();
    drawCtx.save();
    drawCtx.lineCap = "round";
    drawCtx.lineJoin = "round";
    for (let i = 0; i < laserTrail.length - 1; i++) {
      const p1 = laserTrail[i];
      const p2 = laserTrail[i + 1];
      const age = now - p1.time;
      if (age > laserTime) continue;
      const opacity = Math.max(0, 1 - age / laserTime);
      drawCtx.beginPath();
      drawCtx.moveTo(p1.x * w, p1.y * h);
      drawCtx.lineTo(p2.x * w, p2.y * h);
      drawCtx.lineWidth = laserSize * opacity;
      drawCtx.strokeStyle = laserColor;
      drawCtx.globalAlpha = opacity;
      drawCtx.stroke();
    }
    const last = laserTrail[laserTrail.length - 1];
    if (last) {
      const x = last.x * w;
      const y = last.y * h;
      drawCtx.globalAlpha = 1;
      drawCtx.shadowColor = laserColor;
      drawCtx.shadowBlur = 18;
      drawCtx.beginPath();
      drawCtx.arc(x, y, laserSize / 2 + 2, 0, Math.PI * 2);
      drawCtx.fillStyle = laserColor;
      drawCtx.fill();
      drawCtx.shadowBlur = 0;
      drawCtx.beginPath();
      drawCtx.arc(x, y, laserSize / 4, 0, Math.PI * 2);
      drawCtx.fillStyle = "#ffffff";
      drawCtx.fill();
    }
    drawCtx.restore();
  }

  function getCanvasPoint(event) {
    const rect = drawCanvas.getBoundingClientRect();
    // A pointer event that arrives before layout (canvas measured 0x0) divides
    // 0 by 0 and put NaN into stroke.points, which then poisoned every later
    // bounds and hit-test for that object.
    const width = Math.max(1, rect.width);
    const height = Math.max(1, rect.height);

    let x = (event.clientX - rect.left) / width;
    let y = (event.clientY - rect.top) / height;

    x = Math.max(0, Math.min(1, x));
    y = Math.max(0, Math.min(1, y));

    return { x, y };
  }

  function getPointerSamples(event) {
    if (typeof event.getCoalescedEvents === "function") {
      const samples = event.getCoalescedEvents();
      if (samples && samples.length) return samples;
    }
    return [event];
  }

  function appendStrokePoint(stroke, point, pointerType = "mouse") {
    if (!stroke?.points) return;

    const points = stroke.points;
    const last = points[points.length - 1];
    if (!last) {
      points.push(point);
      return;
    }

    const sharpness = Math.max(0, Math.min(1, Number(stroke.sharpness ?? 1)));
    const distance = pointPixelDistance(last, point);
    const minStep =
      pointerType === "touch" ? 1.35 : 0.45 + (1 - sharpness) * 0.55;
    if (distance < minStep) return;

    const maxStep =
      pointerType === "touch" ? 7 : Math.max(2.6, 5.2 - sharpness * 1.7);
    const steps = Math.min(10, Math.max(1, Math.ceil(distance / maxStep)));
    for (let i = 1; i <= steps; i++) {
      points.push(interpolatePoint(last, point, i / steps));
    }
  }

  function appendStrokePointsFromEvent(stroke, event) {
    for (const sample of getPointerSamples(event)) {
      appendStrokePoint(stroke, getCanvasPoint(sample), event.pointerType);
    }
  }

  function refineStrokePoints(points, sharpness = 1) {
    if (!points || points.length < 4) return points || [];
    const amount = Math.max(0.04, Math.min(0.22, (1 - sharpness) * 0.2 + 0.06));
    return points.map((point, index) => {
      if (index === 0 || index === points.length - 1) return point;
      const prev = points[index - 1];
      const next = points[index + 1];
      return {
        x: clamp01(point.x * (1 - amount) + ((prev.x + next.x) / 2) * amount),
        y: clamp01(point.y * (1 - amount) + ((prev.y + next.y) / 2) * amount),
      };
    });
  }

  function compressStrokePoints(points, epsilon = 0.00035) {
    if (!points || points.length <= 2) return points || [];
    function rdp(pts, start, end, eps, bitset) {
      let maxDist = 0;
      let index = start;
      const first = pts[start];
      const last = pts[end];
      const dx = last.x - first.x;
      const dy = last.y - first.y;
      const lenSq = dx * dx + dy * dy;
      for (let i = start + 1; i < end; i++) {
        const p = pts[i];
        let dist = 0;
        if (lenSq === 0) {
          dist = Math.hypot(p.x - first.x, p.y - first.y);
        } else {
          const t = ((p.x - first.x) * dx + (p.y - first.y) * dy) / lenSq;
          const tClamped = Math.max(0, Math.min(1, t));
          const projX = first.x + tClamped * dx;
          const projY = first.y + tClamped * dy;
          dist = Math.hypot(p.x - projX, p.y - projY);
        }
        if (dist > maxDist) {
          maxDist = dist;
          index = i;
        }
      }
      if (maxDist > eps) {
        bitset[index] = 1;
        rdp(pts, start, index, eps, bitset);
        rdp(pts, index, end, eps, bitset);
      }
    }
    const bitset = new Uint8Array(points.length);
    bitset[0] = 1;
    bitset[points.length - 1] = 1;
    rdp(points, 0, points.length - 1, epsilon, bitset);
    const compressed = [];
    for (let i = 0; i < points.length; i++) {
      if (bitset[i]) {
        const p = points[i];
        compressed.push({
          x: Math.round(p.x * 100000) / 100000,
          y: Math.round(p.y * 100000) / 100000,
        });
      }
    }
    return compressed;
  }

  function shouldRejectPointer(event) {
    const stylusOnly = document.getElementById("stylusOnly").checked;
    const fingerWrite = document.getElementById("fingerWrite").checked;

    if (stylusOnly && event.pointerType !== "pen") return true;
    if (!fingerWrite && event.pointerType === "touch") return true;

    if (event.pointerType === "pen") {
      lastPenTime = Date.now();
      return false;
    }

    if (event.pointerType === "touch") {
      if (Date.now() - lastPenTime < 1500) return true;
      // Multi-finger writers are allowed (Note 3 parity): pinch zoom is
      // gated separately via hasTouchWriter(), and large contacts are
      // still treated as palm below.
      const contactTooLarge =
        (event.width && event.width > 42) ||
        (event.height && event.height > 42);
      if (contactTooLarge) return true;
    }

    return false;
  }

  function isPalmErasePointer(event) {
    if (event.pointerType !== "touch" || !isDrawTool()) return false;
    const width = event.width || 0;
    const height = event.height || 0;
    const largeContact = width >= 38 || height >= 38 || width * height >= 1200;
    return largeContact;
  }

  function createPointerDraft(point) {
    if (currentTool === "shape" || currentTool === "compass") {
      return {
        id: createId("shape"),
        kind: "shape",
        shape: currentTool === "compass" ? "circle" : activeShapeType,
        color: shapeSettings.color,
        opacity: shapeSettings.opacity,
        sizeRatio: shapeSettings.size / Math.max(1, drawCanvas.clientWidth),
        start: point,
        end: point,
      };
    }

    if (currentTool === "line") {
      return {
        id: createId("line"),
        kind: "line",
        lineStyle: activeLineStyle,
        color: lineSettings.color,
        opacity: lineSettings.opacity,
        sizeRatio: lineSettings.size / Math.max(1, drawCanvas.clientWidth),
        start: point,
        end: point,
      };
    }

    return null;
  }

  // ---- Multi-pointer ink (simultaneous writers, Note 3 style) ----
  function createInkStrokeAt(point) {
    return {
      id: createId("stroke"),
      tool: activeDrawTool,
      color: currentColor,
      opacity: currentOpacity,
      sharpness: currentSharpness,
      brush: currentBrush,
      sizeRatio: currentSize / Math.max(1, drawCanvas.clientWidth),
      points: [point],
    };
  }

  function startInkEntry(pointerId, point, pointerType) {
    const draft = createPointerDraft(point);
    const entry = {
      stroke: draft ? null : createInkStrokeAt(point),
      draft: draft || null,
      predicted: null,
      lastTime: 0,
      pointerType,
    };
    activeInk.set(pointerId, entry);
    isDrawing = true;
    setDrawingPerformanceMode(true, pointerId);
    return entry;
  }

  function hasTouchWriter() {
    for (const entry of activeInk.values()) {
      if (entry.pointerType === "touch") return true;
    }
    return false;
  }

  // Commit one pointer's in-progress ink (final coalesced points included).
  function finalizeInkEntry(pointerId, event = null, allowTempSelect = false) {
    const entry = activeInk.get(pointerId);
    if (!entry) return null;
    activeInk.delete(pointerId);
    let createdDraft = null;
    if (entry.draft) {
      if (draftHasArea(entry.draft)) {
        pushAnnotation(entry.draft);
        createdDraft = entry.draft;
      }
    } else if (entry.stroke) {
      if (event) appendStrokePointsFromEvent(entry.stroke, event);
      if (entry.stroke.points.length > 1) {
        const recognized = tryRecognizeSmartShape(entry.stroke);
        pushAnnotation(recognized);
      }
    }
    setDrawingPerformanceMode(false, pointerId);
    if (!activeInk.size) isDrawing = false;
    if (
      allowTempSelect &&
      createdDraft &&
      isShapeOrLineTool() &&
      !pinchZoomState
    ) {
      activateTempSelectionForShape(createdDraft);
    } else if (interactionMode === "draw") {
      interactionMode = "idle";
    }
    return true;
  }

  function finalizeAllInkEntries() {
    for (const pointerId of [...activeInk.keys()])
      finalizeInkEntry(pointerId, null);
  }

  function discardAllInkEntries() {
    if (!activeInk.size) return;
    activeInk.clear();
    isDrawing = false;
  }

  function pushAnnotation(stroke) {
    if (window.InfiCloudCoordSync && stroke) {
      window.InfiCloudCoordSync.sendCoords("stroke", stroke);
    }
    if (stroke?.points?.length) {
      stroke.points = refineStrokePoints(
        stroke.points,
        Number(stroke.sharpness ?? 1),
      );
      stroke.points = compressStrokePoints(stroke.points);
    }
    const label = getAnnotationLabel(stroke);
    pageStrokes().push(stroke);
    pushToHistory(currentPageId(), { type: "add", stroke });
    redoHistory[currentPageId()] = [];
    if (!drawStrokeOntoBase(stroke)) strokesBaseValid = false;
    autoSaveLight(label);
    renderThumbnailsSoon();
  }

  function draftHasArea(stroke) {
    if (!stroke || !stroke.start || !stroke.end) return false;
    const dx = Math.abs(stroke.end.x - stroke.start.x) * drawCanvas.clientWidth;
    const dy =
      Math.abs(stroke.end.y - stroke.start.y) * drawCanvas.clientHeight;
    return Math.hypot(dx, dy) > 6;
  }

  function touchPointers() {
    return [...activePointers.values()].filter(
      (pointer) => pointer.pointerType === "touch",
    );
  }

  function pointerDistance(a, b) {
    return Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY);
  }

  function beginPinchZoomIfReady() {
    if (isZoomLocked) return false;
    // Fingers that are actively writing ink never turn into a pinch gesture;
    // they keep drawing. Pen ink is untouched either way.
    if (hasTouchWriter()) return false;
    const touches = touchPointers();
    if (touches.length < 2) return false;
    const distance = pointerDistance(touches[0], touches[1]);
    if (distance < 12) return false;

    const midX = (touches[0].clientX + touches[1].clientX) / 2;
    const midY = (touches[0].clientY + touches[1].clientY) / 2;

    pinchZoomState = {
      startDistance: distance,
      startZoom: zoom,
      midX,
      midY,
    };

    // Cancel in-progress selection drags, but keep any live pen stroke:
    // activeInk entries continue writing through the pinch (Note 3 parity).
    if (selectionTransform) {
      const gesture = selectionTransform;
      selectionTransform = null;
      activeAlignmentGuides = { v: null, h: null, angleText: "" };
      if (gesture.hasMoved) {
        // Objects were already moved in place. Nulling the transform without
        // committing it left the object frozen at the intermediate position
        // with no undo step, because the later pointerup takes the pinch
        // early-return and never reaches finishSelectionTransform.
        strokesBaseValid = false;
        pushEditHistory(
          gesture.before,
          gesture.handle === "move"
            ? "Object moved"
            : "Object resized/rotated",
        );
      }
    }
    if (selectionPath) selectionPath = null;

    if (activeEraserPointers.size) {
      commitAllEraseGestures();
      activeEraserPointers.forEach((id) =>
        setDrawingPerformanceMode(false, id),
      );
      activeEraserPointers.clear();
      eraserPointerRadii.clear();
      eraserPointerLastPoints.clear();
      finishEraserSession();
      eraserPreview = null;
    }

    drawAnnotations();
    setStatus("Pinch zoom");
    return true;
  }

  let _pinchDebounceTimer = null;
  let _pinchStartScaleZoom = 1;

  function endPinchZoom() {
    if (pinchZoomRafId) {
      cancelAnimationFrame(pinchZoomRafId);
      pinchZoomRafId = null;
    }
    pinchZoomState = null;

    // Phase 5: CSS Transform Zoom Optimization — Reset transform & debounce high-res re-render by 300ms
    const stageEl = document.getElementById("stage");
    if (stageEl) {
      stageEl.style.transform = "";
      stageEl.style.transformOrigin = "";
    }

    clearTimeout(_pinchDebounceTimer);
    _pinchDebounceTimer = setTimeout(() => {
      _pinchDebounceTimer = null;
      if (typeof renderCurrentPage === "function") renderCurrentPage();
    }, 300);
  }

  function updatePinchZoom() {
    if (!pinchZoomState) return false;
    const touches = touchPointers();
    if (touches.length < 2) {
      endPinchZoom();
      return false;
    }

    const distance = pointerDistance(touches[0], touches[1]);
    const nextZoom =
      pinchZoomState.startZoom * (distance / pinchZoomState.startDistance);
    if (Number.isFinite(nextZoom) && nextZoom > 0) {
      zoom = clampZoom(nextZoom);
    }

    pinchZoomState.midX = (touches[0].clientX + touches[1].clientX) / 2;
    pinchZoomState.midY = (touches[0].clientY + touches[1].clientY) / 2;

    // Phase 5: Use hardware-accelerated CSS transform ONLY during pinch gesture (0 CPU/PDF render overhead)
    if (!_pinchStartScaleZoom || _pinchStartScaleZoom <= 0)
      _pinchStartScaleZoom = pinchZoomState.startZoom || 1;
    const scaleRatio = zoom / _pinchStartScaleZoom;
    const stageEl = document.getElementById("stage");
    if (stageEl) {
      stageEl.style.transformOrigin = `${pinchZoomState.midX}px ${pinchZoomState.midY}px`;
      stageEl.style.transform = `scale(${scaleRatio.toFixed(3)})`;
    }

    return true;
  }

  function getSelectionRawBoundsPx(
    objects = getSelectedObjects(),
    w = drawCanvas.clientWidth,
    h = drawCanvas.clientHeight,
  ) {
    if (!objects || !objects.length) return null;
    const singleRotated =
      objects.length === 1 && (Number(objects[0].rotation) || 0) !== 0;
    const rects = [];

    for (const stroke of objects) {
      if (!stroke) continue;
      if (stroke.kind === "text") {
        const b = getObjectBounds(stroke, w, h);
        if (b) rects.push(b);
        continue;
      }
      let unrotated = null;
      if (
        (stroke.kind === "shape" ||
          stroke.kind === "line" ||
          stroke.kind === "image") &&
        stroke.start &&
        stroke.end
      ) {
        const rect = normalizedRect(stroke, w, h);
        unrotated = {
          x: rect.x,
          y: rect.y,
          width: Math.max(1, rect.width),
          height: Math.max(1, rect.height),
        };
      } else if (stroke.points?.length) {
        let minX = Infinity;
        let minY = Infinity;
        let maxX = -Infinity;
        let maxY = -Infinity;
        for (const p of stroke.points) {
          minX = Math.min(minX, p.x * w);
          minY = Math.min(minY, p.y * h);
          maxX = Math.max(maxX, p.x * w);
          maxY = Math.max(maxY, p.y * h);
        }
        if (Number.isFinite(minX)) {
          unrotated = {
            x: minX,
            y: minY,
            width: Math.max(1, maxX - minX),
            height: Math.max(1, maxY - minY),
          };
        }
      } else {
        unrotated = getObjectBounds(stroke, w, h);
      }

      if (!unrotated) continue;
      const rotDeg = Number(stroke.rotation) || 0;
      if (singleRotated || !rotDeg) {
        rects.push(unrotated);
      } else {
        const rad = (rotDeg * Math.PI) / 180;
        const cos = Math.abs(Math.cos(rad));
        const sin = Math.abs(Math.sin(rad));
        const cx = unrotated.x + unrotated.width / 2;
        const cy = unrotated.y + unrotated.height / 2;
        const hw = unrotated.width / 2;
        const hh = unrotated.height / 2;
        const rw = hw * cos + hh * sin;
        const rh = hw * sin + hh * cos;
        rects.push({ x: cx - rw, y: cy - rh, width: rw * 2, height: rh * 2 });
      }
    }

    return unionBounds(rects);
  }

  function beginSelectionTransform(event, point, handle) {
    const objects = getSelectedObjects();
    if (!objects.length || objects.every((object) => object.locked))
      return false;
    const bounds = getSelectionBounds();
    if (!bounds) return false;
    const w = Math.max(1, drawCanvas.clientWidth);
    const h = Math.max(1, drawCanvas.clientHeight);
    const rawBounds = getSelectionRawBoundsPx(objects, w, h) || bounds;
    const centerPx = {
      x: bounds.x + bounds.width / 2,
      y: bounds.y + bounds.height / 2,
    };
    const px = point.x * w;
    const py = point.y * h;
    // Handles live on the rotated box, so resize vectors have to be measured in
    // the object's own un-rotated axes or it grows sideways from the pointer.
    const rotationDeg =
      objects.length === 1 ? Number(objects[0].rotation) || 0 : 0;
    const toLocalRad = (-rotationDeg * Math.PI) / 180;
    const cosR = Math.cos(toLocalRad);
    const sinR = Math.sin(toLocalRad);
    const localVx =
      (px - centerPx.x) * cosR - (py - centerPx.y) * sinR;
    const localVy =
      (px - centerPx.x) * sinR + (py - centerPx.y) * cosR;
    const dirX = handle.includes("e") ? 1 : handle.includes("w") ? -1 : 0;
    const dirY = handle.includes("s") ? 1 : handle.includes("n") ? -1 : 0;

    // Pre-cache other objects' centers ONCE at drag start so pointermove never recomputes bounds!
    const selectedSet = new Set(selectedObjectIds);
    const snapTargets = [];
    for (const other of pageStrokes()) {
      if (selectedSet.has(other.id)) continue;
      const ob = getObjectBounds(other, w, h);
      if (ob)
        snapTargets.push({ cx: ob.x + ob.width / 2, cy: ob.y + ob.height / 2 });
    }

    selectionTransform = {
      pointerId: event.pointerId,
      handle,
      dirX,
      dirY,
      before: snapshotObjects(selectedObjectIds),
      startPoint: point,
      rawBounds,
      center: {
        x: centerPx.x / w,
        y: centerPx.y / h,
      },
      startVector: {
        x: localVx,
        y: localVy,
      },
      rotationDeg,
      startAngle: Math.atan2(py - centerPx.y, px - centerPx.x),
      snapTargets,
      hasMoved: false,
    };
    discardAllInkEntries();
    closeEditorPopovers();
    // Keep toolbar visible on initial tap; only hide when actual drag movement occurs
    drawCanvas.setPointerCapture(event.pointerId);
    return true;
  }

  function updateSelectionTransform(event) {
    if (!selectionTransform || selectionTransform.pointerId !== event.pointerId)
      return false;

    const point = getCanvasPoint(event);
    const w = Math.max(1, drawCanvas.clientWidth);
    const h = Math.max(1, drawCanvas.clientHeight);
    const px = point.x * w;
    const py = point.y * h;
    const spx = selectionTransform.startPoint.x * w;
    const spy = selectionTransform.startPoint.y * h;

    if (!selectionTransform.hasMoved) {
      if (Math.hypot(px - spx, py - spy) < 4) {
        return true;
      }
      selectionTransform.hasMoved = true;
      // Rebuild base canvas ONCE when real dragging begins so dragging runs at 60+ FPS!
      strokesBaseValid = false;
      closeObjectEditor();
    }

    restoreObjectSnapshots(selectionTransform.before);
    activeAlignmentGuides = { v: null, h: null, angleText: "" };

    const objects = getSelectedObjects();
    const cx = selectionTransform.center.x * w;
    const cy = selectionTransform.center.y * h;

    if (selectionTransform.handle === "move") {
      let dx = (point.x - selectionTransform.startPoint.x) * w;
      let dy = (point.y - selectionTransform.startPoint.y) * h;

      if (!event.shiftKey) {
        const targetCx = cx + dx;
        const targetCy = cy + dy;
        const snapTol = 6;

        if (Math.abs(targetCx - w / 2) <= snapTol) {
          dx += w / 2 - targetCx;
          activeAlignmentGuides.v = w / 2;
        }
        if (Math.abs(targetCy - h / 2) <= snapTol) {
          dy += h / 2 - targetCy;
          activeAlignmentGuides.h = h / 2;
        }

        for (const target of selectionTransform.snapTargets || []) {
          if (
            activeAlignmentGuides.v === null &&
            Math.abs(cx + dx - target.cx) <= snapTol
          ) {
            dx += target.cx - (cx + dx);
            activeAlignmentGuides.v = target.cx;
          }
          if (
            activeAlignmentGuides.h === null &&
            Math.abs(cy + dy - target.cy) <= snapTol
          ) {
            dy += target.cy - (cy + dy);
            activeAlignmentGuides.h = target.cy;
          }
        }
      }

      for (const object of objects) {
        if (object.locked) continue;
        moveObjectPixels(object, dx, dy);
      }
    } else if (selectionTransform.handle === "rotate") {
      const angle = Math.atan2(py - cy, px - cx);
      const delta = ((angle - selectionTransform.startAngle) * 180) / Math.PI;
      for (const object of objects) {
        if (object.locked) continue;
        let nextRot = ((Number(object.rotation) || 0) + delta + 360) % 360;
        // Snap to 0°, 45°, 90°, 135°, 180°, 225°, 270°, 315°, 360° within ±4°
        if (!event.shiftKey) {
          const nearest45 = Math.round(nextRot / 45) * 45;
          if (Math.abs(nextRot - nearest45) <= 4) {
            nextRot = nearest45 % 360;
          }
        }
        object.rotation = nextRot;
        activeAlignmentGuides.angleText = `${Math.round(nextRot)}°`;
      }
    } else {
      const hName = selectionTransform.handle;
      const rawBounds = selectionTransform.rawBounds || {
        x: cx - 20,
        y: cy - 20,
        width: 40,
        height: 40,
      };
      const rotDeg = selectionTransform.rotationDeg || 0;
      const dirX =
        selectionTransform.dirX ??
        (hName.includes("e") ? 1 : hName.includes("w") ? -1 : 0);
      const dirY =
        selectionTransform.dirY ??
        (hName.includes("s") ? 1 : hName.includes("n") ? -1 : 0);

      // Compute raw delta from pointer start in local unrotated space
      const deltaX = px - spx;
      const deltaY = py - spy;
      const radToLocal = (-rotDeg * Math.PI) / 180;
      const cosL = Math.cos(radToLocal);
      const sinL = Math.sin(radToLocal);
      const localDeltaX = deltaX * cosL - deltaY * sinL;
      const localDeltaY = deltaX * sinL + deltaY * cosL;

      const singleObj = objects.length === 1 ? objects[0] : null;
      const denomW = Math.max(8, rawBounds.width);
      const denomH = Math.max(8, rawBounds.height);

      let sx =
        dirX !== 0
          ? Math.max(0.1, Math.min(8, (denomW + dirX * localDeltaX) / denomW))
          : 1;
      let sy =
        dirY !== 0
          ? Math.max(0.1, Math.min(8, (denomH + dirY * localDeltaY) / denomH))
          : 1;

      if (hName === "e" || hName === "w") {
        sy = 1;
      } else if (hName === "n" || hName === "s") {
        sx = 1;
      } else if (selectionAspectLocked && !event.shiftKey) {
        const scale = Math.max(sx, sy);
        sx = scale;
        sy = scale;
      }

      // Screen-aligned opposite edge/corner in the pre-rotation axis-aligned frame:
      // flipX/flipY reflects around center without displacing world AABB or handle sides,
      // and worldShift applies R(rot) directly to the unflipped local offset (1-S)*(-dir * halfSpan).
      const anchorPxX =
        dirX === 1
          ? rawBounds.x
          : dirX === -1
            ? rawBounds.x + rawBounds.width
            : rawBounds.x + rawBounds.width / 2;
      const anchorPxY =
        dirY === 1
          ? rawBounds.y
          : dirY === -1
            ? rawBounds.y + rawBounds.height
            : rawBounds.y + rawBounds.height / 2;

      const anchorNorm = {
        x: anchorPxX / w,
        y: anchorPxY / h,
      };

      const isSingleText = objects.length === 1 && objects[0].kind === "text";
      if (isSingleText && (dirX !== 0 || dirY !== 0)) {
        const sText =
          dirX !== 0 && dirY === 0
            ? sx
            : dirY !== 0 && dirX === 0
              ? sy
              : Math.max(sx, sy);
        sx = sText;
        sy = sText;
      }

      // Clamp sx/sy for unrotated objects so the dragged edge cannot overshoot [0, 1] and warp shape proportions
      if (!rotDeg && !isSingleText) {
        let maxSx = 8;
        let maxSy = 8;
        if (dirX === 1) {
          const spanX = Math.max(1e-5, (rawBounds.x + rawBounds.width) / w - anchorNorm.x);
          maxSx = Math.min(maxSx, (1 - anchorNorm.x) / spanX);
        } else if (dirX === -1) {
          const spanX = Math.max(1e-5, anchorNorm.x - rawBounds.x / w);
          maxSx = Math.min(maxSx, anchorNorm.x / spanX);
        }
        if (dirY === 1) {
          const spanY = Math.max(1e-5, (rawBounds.y + rawBounds.height) / h - anchorNorm.y);
          maxSy = Math.min(maxSy, (1 - anchorNorm.y) / spanY);
        } else if (dirY === -1) {
          const spanY = Math.max(1e-5, anchorNorm.y - rawBounds.y / h);
          maxSy = Math.min(maxSy, anchorNorm.y / spanY);
        }
        if (hName !== "n" && hName !== "s") sx = Math.max(0.1, Math.min(sx, maxSx));
        if (hName !== "e" && hName !== "w") sy = Math.max(0.1, Math.min(sy, maxSy));
        if (dirX !== 0 && dirY !== 0 && selectionAspectLocked && !event.shiftKey) {
          const clampedUniform = Math.max(0.1, Math.min(sx, sy));
          sx = clampedUniform;
          sy = clampedUniform;
        }
      }

      if (rotDeg && singleObj) {
        // Scale around object center, then shift so the rotated opposite edge stays pinned in world space.
        const oldBounds = getObjectBounds(singleObj, w, h);
        const cOldX = oldBounds
          ? oldBounds.x + oldBounds.width / 2
          : rawBounds.x + rawBounds.width / 2;
        const cOldY = oldBounds
          ? oldBounds.y + oldBounds.height / 2
          : rawBounds.y + rawBounds.height / 2;

        scaleObject(singleObj, sx, sy, { x: cOldX / w, y: cOldY / h });

        const localShiftX = (1 - sx) * (anchorPxX - cOldX);
        const localShiftY = (1 - sy) * (anchorPxY - cOldY);
        const radToWorld = (rotDeg * Math.PI) / 180;
        const cosW = Math.cos(radToWorld);
        const sinW = Math.sin(radToWorld);
        const worldShiftX = localShiftX * cosW - localShiftY * sinW;
        const worldShiftY = localShiftX * sinW + localShiftY * cosW;

        const newBounds = getObjectBounds(singleObj, w, h);
        const cNewX = newBounds ? newBounds.x + newBounds.width / 2 : cOldX;
        const cNewY = newBounds ? newBounds.y + newBounds.height / 2 : cOldY;
        const deltaCenterX = cOldX + worldShiftX - cNewX;
        const deltaCenterY = cOldY + worldShiftY - cNewY;
        offsetObject(singleObj, deltaCenterX / w, deltaCenterY / h);
      } else {
        for (const object of objects) {
          if (object.locked) continue;
          scaleObject(object, sx, sy, anchorNorm);
        }
      }
    }

    // Notice: We do NOT set strokesBaseValid = false here because unselected strokes are already cached on strokesBaseCanvas!
    drawAnnotations();
    return true;
  }

  function finishSelectionTransform(event) {
    if (!selectionTransform || selectionTransform.pointerId !== event.pointerId)
      return false;
    const hadMoved = selectionTransform.hasMoved;
    const before = selectionTransform.before;
    const actionLabel =
      selectionTransform.handle === "move"
        ? "Object moved"
        : "Object resized/rotated";
    const startPt = selectionTransform.startPoint;
    const handle = selectionTransform.handle;
    const wasTempActive = isTempSelectionActive();
    selectionTransform = null;
    activeAlignmentGuides = { v: null, h: null, angleText: "" };
    if (hadMoved) {
      strokesBaseValid = false;
      pushEditHistory(before, actionLabel);
      refreshAfterObjectEdit();
      if (selectedObjectIds.length) {
        openObjectEditor();
        positionObjectEditor();
      }
      if (wasTempActive && isTempSelectionActive()) {
        interactionMode = "idle";
        startTempSelectTimer(5000);
        drawAnnotations();
      }
      return true;
    }

    if (wasTempActive && isTempSelectionActive()) {
      interactionMode = "idle";
      if (selectedObjectIds.length) {
        openObjectEditor();
        positionObjectEditor();
      }
      startTempSelectTimer(5000);
      drawAnnotations();
      return true;
    }

    // Single tap without dragging (!hadMoved)
    if (handle === "move") {
      const tapPt = startPt || getCanvasPoint(event);
      const viewW = Math.max(1, drawCanvas.clientWidth);
      const tappedObj = findTopObjectAt(tapPt, 14 / viewW);

      if (selectedObjectIds.length > 1) {
        if (tappedObj && selectedObjectIds.includes(tappedObj.id)) {
          // Deselect tapped object from multi-selection
          selectedObjectIds = selectedObjectIds.filter(
            (id) => id !== tappedObj.id,
          );
          _lastDeselectedTime = Date.now();
          strokesBaseValid = false;
          drawAnnotations();
          openObjectEditor();
          positionObjectEditor();
          setStatus(`${selectedObjectIds.length} selected`);
          return true;
        } else if (!tappedObj) {
          // Tap on empty canvas inside selection box without dragging -> clear selection
          clearSelection(true);
          return true;
        }
      } else if (selectedObjectIds.length === 1) {
        if (!tappedObj) {
          // Tap on empty canvas without dragging -> clear selection
          clearSelection(true);
          return true;
        }
      }
    }

    if (selectedObjectIds.length) {
      openObjectEditor();
      positionObjectEditor();
    }
    return true;
  }

  function cancelSelectionTransform(event) {
    if (!selectionTransform || selectionTransform.pointerId !== event.pointerId)
      return false;
    restoreObjectSnapshots(selectionTransform.before);
    selectionTransform = null;
    activeAlignmentGuides = { v: null, h: null, angleText: "" };
    strokesBaseValid = false;
    if (interactionMode === "move" || interactionMode === "resize") {
      interactionMode = "idle";
    }
    if (isTempSelectionActive()) {
      startTempSelectTimer(5000);
    }
    drawAnnotations();
    return true;
  }

  function openEditorForCanvasObject(point, append = false) {
    const object = findTopObjectAt(
      point,
      14 / Math.max(1, drawCanvas.clientWidth),
    );
    if (!object) {
      clearSelection(true);
      return false;
    }
    if (selectedObjectIds.length > 1 && selectedObjectIds.includes(object.id)) {
      selectedObjectIds = selectedObjectIds.filter((id) => id !== object.id);
      _lastDeselectedTime = Date.now();
      strokesBaseValid = false;
      if (!selectedObjectIds.length) {
        clearSelection(true);
      } else {
        drawAnnotations();
        openObjectEditor();
        positionObjectEditor();
        setStatus(`${selectedObjectIds.length} selected`);
      }
      return true;
    }
    selectObject(object, append);
    if (append || selectedObjectIds.length > 1) {
      // The separate "click" listener below fires right after this gesture.
      // Without the guard it sees the selection it just grew — by Shift/Ctrl
      // add, or by expanding a group — and immediately subtracts the tapped
      // object again, so both looked like they did nothing.
      _lastDeselectedTime = Date.now();
    }
    openObjectEditor();
    return true;
  }

  function beginSelectionMove(event, point) {
    const append = event.shiftKey || event.ctrlKey || event.metaKey;
    if (!append && selectionMoveTargetAt(point)) {
      closeEditorPopovers();
      setStatus("Move object");
      if (!beginSelectionTransform(event, point, "move")) return false;
      // This multi-selection existed before the gesture, so a tap inside it may
      // edit its membership.
      selectionTransform.tapTogglesSelection = true;
      return true;
    }

    if (append) return false;

    const object = findTopObjectAt(point);
    if (!object) return false;
    selectObject(object, false);
    closeEditorPopovers();
    setStatus("Move object");
    if (!beginSelectionTransform(event, point, "move")) return false;
    // A grouped object expands to the whole group here; the release of this same
    // tap must not then subtract the object the user just tapped, and neither
    // must the "click" listener that follows the gesture.
    selectionTransform.tapTogglesSelection = false;
    if (selectedObjectIds.length > 1) _lastDeselectedTime = Date.now();
    return true;
  }

  function beginSelectionPath(event, point) {
    selectionPath = {
      pointerId: event.pointerId,
      points: [point],
      active: false,
      append: event.shiftKey || event.ctrlKey || event.metaKey,
      baseIds:
        event.shiftKey || event.ctrlKey || event.metaKey
          ? [...selectedObjectIds]
          : [],
    };
    discardAllInkEntries();
    drawCanvas.setPointerCapture(event.pointerId);
    return true;
  }

  let _lastLassoCheckTime = 0;

  function updateSelectionPath(event) {
    if (!selectionPath || selectionPath.pointerId !== event.pointerId)
      return false;
    const point = getCanvasPoint(event);
    const pts = selectionPath.points;
    const lastPt = pts[pts.length - 1];

    // Only push point if moved at least ~4px to keep path array small and fast
    if (lastPt && pointPixelDistance(lastPt, point) < 4) {
      return true;
    }
    pts.push(point);

    const start = pts[0];
    const dx = Math.abs(point.x - start.x) * drawCanvas.clientWidth;
    const dy = Math.abs(point.y - start.y) * drawCanvas.clientHeight;

    if (!selectionPath.active && (pts.length > 2 || Math.hypot(dx, dy) > 8)) {
      selectionPath.active = true;
      closeObjectEditor();
    }

    if (selectionPath.active) {
      const now = performance.now();
      // Throttle hit-testing to at most once every 90ms during drag so UI never hangs
      if (now - _lastLassoCheckTime > 90) {
        _lastLassoCheckTime = now;
        const tolerance = 4;
        selectedObjectIds = getObjectsNearPath(
          pts,
          tolerance,
          selectionPath.baseIds,
        );
        setStatus(
          selectedObjectIds.length
            ? `${selectedObjectIds.length} selected`
            : "Selecting freehand",
        );
      }
      drawAnnotations();
    }

    return true;
  }

  let cropConfirmPillEl = null;

  function removeCropConfirmPill() {
    if (cropConfirmPillEl) {
      cropConfirmPillEl.remove();
      cropConfirmPillEl = null;
    }
  }

  function cropCanvasRegionToImageObject(normRect) {
    removeCropConfirmPill();
    if (!normRect || normRect.w < 0.02 || normRect.h < 0.02) return;

    const dpr = getEffectiveDPR();
    const srcX = Math.max(0, Math.floor(normRect.x * pdfCanvas.width));
    const srcY = Math.max(0, Math.floor(normRect.y * pdfCanvas.height));
    const srcW = Math.min(
      pdfCanvas.width - srcX,
      Math.max(1, Math.floor(normRect.w * pdfCanvas.width)),
    );
    const srcH = Math.min(
      pdfCanvas.height - srcY,
      Math.max(1, Math.floor(normRect.h * pdfCanvas.height)),
    );
    if (srcW < 8 || srcH < 8) return;

    const tempCanvas = document.createElement("canvas");
    tempCanvas.width = srcW;
    tempCanvas.height = srcH;
    const tCtx = tempCanvas.getContext("2d");

    // Composite PDF/board background + existing strokes in that region
    tCtx.drawImage(pdfCanvas, srcX, srcY, srcW, srcH, 0, 0, srcW, srcH);
    if (strokesBaseCanvas && strokesBaseCanvas.width > 0) {
      tCtx.drawImage(
        strokesBaseCanvas,
        srcX,
        srcY,
        srcW,
        srcH,
        0,
        0,
        srcW,
        srcH,
      );
    }

    const dataUrl = tempCanvas.toDataURL("image/png");
    const offsetX = Math.min(0.03, 1 - (normRect.x + normRect.w));
    const offsetY = Math.min(0.03, 1 - (normRect.y + normRect.h));

    const croppedObj = {
      id: createId("image"),
      kind: "image",
      src: dataUrl,
      start: {
        x: clamp01(normRect.x + offsetX),
        y: clamp01(normRect.y + offsetY),
      },
      end: {
        x: clamp01(normRect.x + normRect.w + offsetX),
        y: clamp01(normRect.y + normRect.h + offsetY),
      },
      opacity: 1,
      strokeColor: "#38bdf8",
      sizeRatio: 2 / Math.max(1, drawCanvas.clientWidth),
    };

    pushAnnotation(croppedObj);
    selectedObjectIds = [croppedObj.id];
    copiedObjectBundle = [cloneStrokeFast(croppedObj)];
    strokesBaseValid = false;
    drawAnnotations();
    openObjectEditor();
    setStatus("✂️ Region extracted as movable sticker (& copied!)");
  }

  function showCropRegionPrompt(points) {
    removeCropConfirmPill();
    if (!points || points.length < 3) return;
    let minX = Infinity,
      minY = Infinity,
      maxX = -Infinity,
      maxY = -Infinity;
    for (const p of points) {
      if (p.x < minX) minX = p.x;
      if (p.x > maxX) maxX = p.x;
      if (p.y < minY) minY = p.y;
      if (p.y > maxY) maxY = p.y;
    }
    const normRect = { x: minX, y: minY, w: maxX - minX, h: maxY - minY };
    if (
      normRect.w * drawCanvas.clientWidth < 28 ||
      normRect.h * drawCanvas.clientHeight < 28
    )
      return;

    const stageRect = stage.getBoundingClientRect();
    const leftPx = Math.min(
      window.innerWidth - 220,
      Math.max(
        12,
        stageRect.left + (minX + normRect.w / 2) * stageRect.width - 95,
      ),
    );
    const topPx = Math.min(
      window.innerHeight - 60,
      Math.max(12, stageRect.top + maxY * stageRect.height + 10),
    );

    cropConfirmPillEl = document.createElement("button");
    cropConfirmPillEl.type = "button";
    cropConfirmPillEl.style.cssText = `
        position:fixed; left:${leftPx}px; top:${topPx}px; z-index:9999;
        display:inline-flex; align-items:center; gap:8px; padding:8px 14px;
        border-radius:999px; background:linear-gradient(135deg,#0284c7,#2563eb);
        color:#fff; font-weight:800; font-size:13px; border:1px solid rgba(255,255,255,0.28);
        box-shadow:0 8px 24px rgba(2,132,199,0.45); cursor:pointer;
      `;
    cropConfirmPillEl.innerHTML = `<span>✂️ Crop / Extract Area</span>`;
    cropConfirmPillEl.onclick = (e) => {
      e.stopPropagation();
      cropCanvasRegionToImageObject(normRect);
    };
    document.body.appendChild(cropConfirmPillEl);
    setTimeout(removeCropConfirmPill, 6500);
  }

  function finishSelectionPath(event) {
    if (!selectionPath || selectionPath.pointerId !== event.pointerId)
      return false;
    const pathData = selectionPath;
    selectionPath = null;
    removeCropConfirmPill();

    if (pathData.active) {
      const tolerance = 4;
      selectedObjectIds = getObjectsNearPath(
        pathData.points,
        tolerance,
        pathData.baseIds,
      );
      drawAnnotations();
      if (selectedObjectIds.length) {
        openObjectEditor();
        setStatus(`${selectedObjectIds.length} selected`);
      } else {
        closeObjectEditor();
        // If user marked an area on a PDF/Slide with no strokes selected, offer 1-tap Crop/Extract!
        showCropRegionPrompt(pathData.points);
        setStatus("Tap '✂️ Crop / Extract Area' to snip PDF/Board region");
      }
      return true;
    }

    openEditorForCanvasObject(pathData.points[0], pathData.append);
    return true;
  }

  function cancelSelectionPath(event) {
    if (!selectionPath || selectionPath.pointerId !== event.pointerId)
      return false;
    selectionPath = null;
    drawAnnotations();
    return true;
  }

  // Passive tracker: remembers where the user last touched/tapped/clicked
  // on the board so the Zoom In / Zoom Out buttons know where to zoom
  // toward. Runs independently of drawing/eraser/selection logic below —
  // it only records a point, never calls preventDefault or consumes the
  // event.
  viewer.addEventListener("pointerdown", (event) => {
    lastZoomFocalClientPoint = { x: event.clientX, y: event.clientY };
  });
  viewer.addEventListener("pointermove", (event) => {
    // Only track hover for mouse/pen — for touch, pointerdown (the tap
    // itself) is the meaningful "where did the user point" signal.
    if (event.pointerType === "touch" && !(event.buttons & 1)) return;
    lastZoomFocalClientPoint = { x: event.clientX, y: event.clientY };
  });

  drawCanvas.addEventListener("pointerdown", (event) => {
    if (!currentItem()) return;
    const drawPop = document.getElementById("drawPopover");
    const wasDrawPopoverOpen = Boolean(
      drawPop &&
      !drawPop.classList.contains("hidden") &&
      window.getComputedStyle(drawPop).display !== "none"
    );
    cancelInkToText();
    closePopovers();
    event.preventDefault();

    canvasPointerStart = {
      pointerId: event.pointerId,
      clientX: event.clientX,
      clientY: event.clientY,
    };
    const point = getCanvasPoint(event);
    canvasPointerMoved = false;
    activePointers.set(event.pointerId, event);

    if (event.pointerType === "touch" && beginPinchZoomIfReady()) return;

    // Emoji mode: tap anywhere on the canvas to stamp the selected emoji.
    if (currentTool === "emoji") {
      if (wasDrawPopoverOpen) return;
      const now = Date.now();
      if (now - _lastEmojiStampTime < 250) return;
      _lastEmojiStampTime = now;

      const emojiPoint =
        point && typeof point.x === "number" && typeof point.y === "number"
          ? point
          : (() => {
              const canvasRect = drawCanvas.getBoundingClientRect();
              return {
                x: clamp01(
                  (event.clientX - canvasRect.left) / canvasRect.width,
                ),
                y: clamp01(
                  (event.clientY - canvasRect.top) / canvasRect.height,
                ),
                _clientX: event.clientX,
                _clientY: event.clientY,
              };
            })();
      if (typeof stampEmojiAtCanvasPoint === "function") {
        stampEmojiAtCanvasPoint(emojiPoint, activeSelectedEmoji);
      }
      return;
    }

    // Selection handles & interior/border drag for select mode OR active temp shape selection
    if (currentTool === "select") {
      const selectionHandle = selectionHandleAt(point);
      if (
        selectionHandle &&
        beginSelectionTransform(event, point, selectionHandle)
      )
        return;
      if (beginSelectionMove(event, point)) return;
    } else if (isTempSelectionActive()) {
      const tempShape = getTempSelectedShape();
      const selectionHandle = selectionHandleAt(point);
      if (
        selectionHandle &&
        beginSelectionTransform(event, point, selectionHandle)
      ) {
        pauseTempSelectTimer();
        interactionMode = "resize";
        return;
      }
      if (!event.altKey && isPointOnTempSelectedShapeForMove(tempShape, point)) {
        if (beginSelectionTransform(event, point, "move")) {
          pauseTempSelectTimer();
          interactionMode = "move";
          return;
        }
      }
      // Clicked outside, inside hollow shape interior, or holding Alt -> dismiss temp selection & draw immediately
      clearTempSelection(false);
    }

    if (currentTool === "select") {
      beginSelectionPath(event, point);
      return;
    }

    // When not in select mode, any canvas tap clears residual selection silently
    if (selectedObjectIds.length > 0 && currentTool !== "select") {
      selectedObjectIds = [];
      closeObjectEditor();
      drawAnnotations();
    }

    if (objectEditorEl?.classList.contains("open")) closeObjectEditor();

    if (isPalmErasePointer(event)) {
      activeEraserPointers.add(event.pointerId);
      eraserPointerRadii.set(event.pointerId, 42);
      eraserPointerLastPoints.set(event.pointerId, point);
      drawCanvas.setPointerCapture(event.pointerId);
      beginEraserSession();
      setDrawingPerformanceMode(true, event.pointerId);
      eraserPreview = { point, block: eraserBlockFromSize(42) };
      beginEraseGesture(event.pointerId, point, 42);
      setStatus("Palm erase");
      return;
    }

    if (shouldRejectPointer(event)) {
      setStatus("Palm / touch ignored");
      return;
    }

    drawCanvas.setPointerCapture(event.pointerId);

    if (currentTool === "laser") {
      isDrawing = true;
      laserTrail.push({ x: point.x, y: point.y, time: Date.now() });
      if (!laserTrailRafId)
        laserTrailRafId = requestAnimationFrame(stepLaserAnimation);
      drawAnnotations(null, point);
      return;
    }

    if (currentTool === "eraser") {
      activeEraserPointers.add(event.pointerId);
      const eraserSize = activeEraserRadius();
      eraserPointerRadii.set(event.pointerId, eraserSize);
      eraserPointerLastPoints.set(event.pointerId, point);
      beginEraserSession();
      setDrawingPerformanceMode(true, event.pointerId);
      eraserPreview = { point, block: eraserBlockFromSize(eraserSize) };
      beginEraseGesture(event.pointerId, point, eraserSize);
      return;
    }

    if (currentTool === "text") {
      openTextEditor(point);
      return;
    }

    interactionMode = "draw";
    startInkEntry(event.pointerId, point, event.pointerType);
    drawAnnotations();
  });

  // Throttle pointermove redraws in performance mode
  const _MOVE_DRAW_INTERVAL = 16; // ~60fps cap for performance mode

  drawCanvas.addEventListener("pointermove", (event) => {
    if (!currentItem()) return;

    if (event.pointerType === "pen") lastPenTime = Date.now();
    if (activePointers.has(event.pointerId))
      activePointers.set(event.pointerId, event);

    if (canvasPointerStart?.pointerId === event.pointerId) {
      canvasPointerMoved =
        canvasPointerMoved ||
        Math.hypot(
          event.clientX - canvasPointerStart.clientX,
          event.clientY - canvasPointerStart.clientY,
        ) > 6;
    }

    // Run selection transforms & hover cursors in select mode OR active post-draw temp selection
    if (currentTool === "select" || isTempSelectionActive()) {
      if (updateSelectionTransform(event)) return;
      if (currentTool === "select" && updateSelectionPath(event)) return;
      if (!activePointers.size && event.pointerType !== "touch") {
        const hoverPt = getCanvasPoint(event);
        const h = selectionHandleAt(hoverPt);
        if (h === "nw" || h === "se") drawCanvas.style.cursor = "nwse-resize";
        else if (h === "ne" || h === "sw") drawCanvas.style.cursor = "nesw-resize";
        else if (h === "n" || h === "s") drawCanvas.style.cursor = "ns-resize";
        else if (h === "e" || h === "w") drawCanvas.style.cursor = "ew-resize";
        else if (h === "rotate") drawCanvas.style.cursor = "grab";
        else if (currentTool === "select") {
          drawCanvas.style.cursor = selectionMoveTargetAt(hoverPt)
            ? "move"
            : "default";
        } else {
          const tempShape = getTempSelectedShape();
          drawCanvas.style.cursor =
            !event.altKey && isPointOnTempSelectedShapeForMove(tempShape, hoverPt)
              ? "move"
              : "crosshair";
        }
      }
    } else {
      // If somehow selection state leaked, cancel it
      if (selectionTransform) {
        selectionTransform = null;
      }
      if (selectionPath) {
        selectionPath = null;
      }
    }

    if (event.pointerType === "touch" && updatePinchZoom()) return;

    const point = getCanvasPoint(event);

    if (activeEraserPointers.has(event.pointerId)) {
      const eraserSize = eraserPointerRadii.get(event.pointerId) || 24;
      eraserPreview = { point, block: eraserBlockFromSize(eraserSize) };
      eraseAlongPath(event.pointerId, point, eraserSize);
      return;
    }

    if (shouldRejectPointer(event) && !isDrawing) return;

    if (currentTool === "laser") {
      laserTrail.push({ x: point.x, y: point.y, time: Date.now() });
      if (!laserTrailRafId)
        laserTrailRafId = requestAnimationFrame(stepLaserAnimation);
      drawAnnotations(null, point, null);
      return;
    }

    // Any pointer with a live ink entry (primary or secondary writer) updates here.
    const entry = activeInk.get(event.pointerId);
    if (!entry) return;

    // 1. Shape/Line drafts
    if (entry.draft) {
      entry.draft.end = point;
      if (isPerfMode()) {
        const now = Date.now();
        if (now - entry.lastTime < _MOVE_DRAW_INTERVAL) return;
        entry.lastTime = now;
      }
      drawAnnotations();
      return;
    }

    // 2. Freehand: ALWAYS record coalesced pointer points before throttling
    if (!entry.stroke) return;
    appendStrokePointsFromEvent(entry.stroke, event);

    // 3. Throttle canvas redraws in performance mode (without dropping recorded points)
    if (isPerfMode()) {
      const now = Date.now();
      if (now - entry.lastTime < _MOVE_DRAW_INTERVAL) {
        return;
      }
      entry.lastTime = now;
    }

    // 4. Calculate predicted point for zero-latency rendering
    let predictedPoint = null;
    const strokePoints = entry.stroke.points;
    if (strokePoints && strokePoints.length >= 3) {
      const p1 = strokePoints[strokePoints.length - 1];
      const p2 = strokePoints[strokePoints.length - 2];
      const p3 = strokePoints[strokePoints.length - 3];
      const velX = (p1.x - p2.x) * 0.6 + (p2.x - p3.x) * 0.4;
      const velY = (p1.y - p2.y) * 0.6 + (p2.y - p3.y) * 0.4;

      predictedPoint = {
        x: Math.max(0, Math.min(1, p1.x + velX * 0.5)),
        y: Math.max(0, Math.min(1, p1.y + velY * 0.5)),
      };
    } else if (strokePoints && strokePoints.length >= 2) {
      const last = strokePoints[strokePoints.length - 1];
      const secondLast = strokePoints[strokePoints.length - 2];
      const velX = last.x - secondLast.x;
      const velY = last.y - secondLast.y;

      predictedPoint = {
        x: Math.max(0, Math.min(1, last.x + velX * 0.3)),
        y: Math.max(0, Math.min(1, last.y + velY * 0.3)),
      };
    }
    entry.predicted = predictedPoint;

    // 5. Schedule RAF draw (in-progress strokes are read from activeInk at paint time)
    drawAnnotations();
  });

  drawCanvas.addEventListener("pointerup", (event) => {
    activePointers.delete(event.pointerId);

    // Process selection finish when in select mode OR active temp shape selection
    if (currentTool === "select" || isTempSelectionActive()) {
      if (finishSelectionTransform(event)) return;
      if (currentTool === "select" && finishSelectionPath(event)) return;
    } else {
      if (selectionTransform) {
        // Dropping the transform alone left the objects where the abandoned
        // drag put them, with nothing in the history to undo back to.
        restoreObjectSnapshots(selectionTransform.before);
        selectionTransform = null;
        strokesBaseValid = false;
      }
      if (selectionPath) {
        selectionPath = null;
      }
    }

    if (pinchZoomState && touchPointers().length < 2) {
      endPinchZoom();
      saveClassSession({
        silent: true,
        skipInfiCloudSave: true,
        localOnly: true,
      });
      // This early return skips the normal finish paths below, so release the
      // pointer's own work first: a laser stroke interrupted by a pinch used
      // to leave isDrawing true, which freezes the clock (see the isDrawing
      // guard in updateTopDateTime) until the window blurs.
      if (activeInk.has(event.pointerId)) {
        finalizeInkEntry(event.pointerId, event);
      } else if (currentTool === "laser" && !activeInk.size) {
        isDrawing = false;
      }
      drawAnnotations();
      return;
    }

    if (activeEraserPointers.has(event.pointerId)) {
      commitEraseGesture(event.pointerId);
      activeEraserPointers.delete(event.pointerId);
      eraserPointerRadii.delete(event.pointerId);
      eraserPointerLastPoints.delete(event.pointerId);
      if (!activeEraserPointers.size) finishEraserSession();
      if (!activeEraserPointers.size) eraserPreview = null;
      setDrawingPerformanceMode(false, event.pointerId);
      drawAnnotations();
      return;
    }

    if (!currentItem()) return;

    if (currentTool === "laser") {
      isDrawing = false;
      drawAnnotations();
      return;
    }

    if (!activeInk.has(event.pointerId)) return;

    finalizeInkEntry(event.pointerId, event, true);
    drawAnnotations();
  });

  // Fully resets all in-progress drawing/erasing state. Used by
  // pointercancel, and also by situations where pointerup/pointercancel
  // never arrive at all (losing pointer capture unexpectedly, the window
  // losing focus mid-erase, a browser/OS popup stealing the pointer) —
  // those were exactly the cases that left the eraser "stuck" active.
  function forceResetDrawingInputState(pointerId = null) {
    if (pointerId !== null) {
      commitEraseGesture(pointerId);
      finalizeInkEntry(pointerId, null);
      activePointers.delete(pointerId);
      activeEraserPointers.delete(pointerId);
      eraserPointerRadii.delete(pointerId);
      eraserPointerLastPoints.delete(pointerId);
    } else {
      commitAllEraseGestures();
      finalizeAllInkEntries();
      activePointers.clear();
      activeEraserPointers.clear();
      eraserPointerRadii.clear();
      eraserPointerLastPoints.clear();
      setDrawingPerformanceMode(false);
    }
    if (!activeEraserPointers.size) {
      finishEraserSession();
      eraserPreview = null;
    }
    endPinchZoom();
    if (!activeInk.size) isDrawing = false;
    if (interactionMode !== "idle") interactionMode = "idle";
    if (isTempSelectionActive() && tempSelectPaused && !selectionTransform) {
      startTempSelectTimer(5000);
    }
    drawAnnotations();
  }

  drawCanvas.addEventListener("pointercancel", (event) => {
    cancelSelectionTransform(event);
    cancelSelectionPath(event);
    if (touchPointers().length < 2) endPinchZoom();
    forceResetDrawingInputState(event.pointerId);
  });

  // If the browser drops pointer capture without a pointerup/pointercancel
  // (can happen with some stylus/palm-rejection drivers), clean up the
  // same way so the eraser doesn't stay stuck "on".
  drawCanvas.addEventListener("lostpointercapture", (event) => {
    if (activeEraserPointers.has(event.pointerId) || isDrawing) {
      forceResetDrawingInputState(event.pointerId);
    }
  });

  // If the app/tab loses focus mid-erase (alt-tab, a native dialog,
  // switching apps on a tablet), there's no guarantee pointerup ever
  // fires — reset everything so the eraser isn't still "on" on return.
  window.addEventListener("blur", () => forceResetDrawingInputState());
  document.addEventListener("visibilitychange", () => {
    if (document.hidden) forceResetDrawingInputState();
  });

  // Laptop touchpad pinch-zoom support: browsers report a two-finger
  // trackpad pinch as a wheel event with ctrlKey set (this is also how
  // Ctrl+scroll arrives, so it doubles as a keyboard-modifier zoom too).
  // Uses the exact same focal-point math as the touch pinch handler above
  // so the cursor position — not a fixed origin — stays anchored under
  // the pointer through the zoom.
  let trackpadZoomRafId = null;
  let trackpadZoomPending = null;

  viewer.addEventListener(
    "wheel",
    (event) => {
      if (isZoomLocked) {
        event.preventDefault();
        return;
      }
      if (!event.ctrlKey) return; // plain scroll — leave untouched
      if (!currentItem()) return;
      event.preventDefault();

      const zoomFactor = Math.exp(-event.deltaY * 0.01);
      const nextZoom = zoom * zoomFactor;
      if (Number.isFinite(nextZoom) && nextZoom > 0) {
        zoom = clampZoom(nextZoom);
      }

      trackpadZoomPending = { midX: event.clientX, midY: event.clientY };

      // Throttle to one render per animation frame, same as touch pinch.
      if (!trackpadZoomRafId) {
        trackpadZoomRafId = requestAnimationFrame(() => {
          trackpadZoomRafId = null;
          if (!trackpadZoomPending || !currentItem()) return;
          const { midX, midY } = trackpadZoomPending;
          trackpadZoomPending = null;

          const rectBefore = stage.getBoundingClientRect();
          const fracX = rectBefore.width
            ? (midX - rectBefore.left) / rectBefore.width
            : 0.5;
          const fracY = rectBefore.height
            ? (midY - rectBefore.top) / rectBefore.height
            : 0.5;

          renderCurrentPage();

          const rectAfter = stage.getBoundingClientRect();
          const actualX = rectAfter.left + fracX * rectAfter.width;
          const actualY = rectAfter.top + fracY * rectAfter.height;
          viewer.scrollLeft += actualX - midX;
          viewer.scrollTop += actualY - midY;
        });
      }
    },
    { passive: false },
  );

  drawCanvas.addEventListener("click", (event) => {
    if (!currentItem() || canvasPointerMoved) return;
    if (Date.now() - _lastDeselectedTime < 300) return;
    // Object selection on click only in select mode
    if (currentTool === "select") {
      const hitObject = findTopObjectAt(
        getCanvasPoint(event),
        14 / Math.max(1, drawCanvas.clientWidth),
      );
      if (hitObject) {
        if (selectedObjectIds.length > 1 && selectedObjectIds.includes(hitObject.id)) {
          selectedObjectIds = selectedObjectIds.filter((id) => id !== hitObject.id);
          strokesBaseValid = false;
          if (!selectedObjectIds.length) {
            clearSelection(true);
          } else {
            drawAnnotations();
            openObjectEditor();
            positionObjectEditor();
            setStatus(`${selectedObjectIds.length} selected`);
          }
          return;
        }
        selectObject(hitObject, event.shiftKey || event.ctrlKey || event.metaKey);
      } else {
        clearSelection(true);
      }
    }
  });

  drawCanvas.addEventListener("dblclick", (event) => {
    if (!currentItem()) return;
    event.preventDefault();
  });

  function beginEraserSession() {
    if (eraserSession) return;
    eraserSession = {
      pageId: currentPageId(),
      before: clonePageObjectsFast(pageStrokes()),
      changed: false,
    };
  }

  function finishEraserSession() {
    strokesBaseValid = false;

    if (!eraserSession) return;
    const session = eraserSession;
    eraserSession = null;

    if (!session.changed) return;
    const after = clonePageObjectsFast(pageStrokes(session.pageId));

    pageHistory(session.pageId).push({
      type: "snapshot",
      before: session.before,
      after,
    });
    redoHistory[session.pageId] = [];
    autoSaveLight("Eraser used", session.pageId);
    renderThumbnailsSoon();
  }

  function pointToPixel(
    point,
    w = drawCanvas.clientWidth,
    h = drawCanvas.clientHeight,
  ) {
    return { x: point.x * w, y: point.y * h };
  }

  function pointPixelDistance(
    a,
    b,
    w = drawCanvas.clientWidth,
    h = drawCanvas.clientHeight,
  ) {
    return Math.hypot((a.x - b.x) * w, (a.y - b.y) * h);
  }

  function requestEraserRedraw() {
    strokesBaseValid = false;
    drawAnnotations();
  }

  // Erase preview: the gesture path is recorded and punched into the frame
  // with destination-out (no base rebuild per move). The structural vector
  // split only runs once, on commit (pointerup/cancel).
  function beginEraseGesture(pointerId, point, pixelRadius) {
    eraseGesturePaths.set(pointerId, {
      points: [point],
      radius: pixelRadius,
      last: point,
    });
    drawAnnotations();
  }

  function eraseAlongPath(pointerId, point, pixelRadius = 24) {
    const gesture = eraseGesturePaths.get(pointerId);
    if (!gesture) {
      beginEraseGesture(pointerId, point, pixelRadius);
      return;
    }
    const block = eraserBlockFromSize(pixelRadius);
    const minStep = Math.max(4, Math.min(10, block.height * 0.22));
    const distance = pointPixelDistance(gesture.last, point);
    if (distance >= minStep) {
      const steps = Math.min(24, Math.max(1, Math.ceil(distance / minStep)));
      for (let i = 1; i <= steps; i++) {
        gesture.points.push(interpolatePoint(gesture.last, point, i / steps));
      }
      gesture.last = point;
    }
    drawAnnotations();
  }

  function commitEraseGesture(pointerId) {
    const gesture = eraseGesturePaths.get(pointerId);
    if (!gesture) return;
    eraseGesturePaths.delete(pointerId);
    let hitAny = false;
    for (const p of gesture.points) {
      if (eraseAt(p, gesture.radius, false)) hitAny = true;
    }
    if (hitAny) {
      strokesBaseValid = false;
      drawAnnotations();
    }
  }

  function commitAllEraseGestures() {
    if (!eraseGesturePaths.size) return;
    for (const pointerId of [...eraseGesturePaths.keys()])
      commitEraseGesture(pointerId);
  }

  function drawEraseGestureLayer(ctx, w, h) {
    if (!eraseGesturePaths.size) return;
    ctx.save();
    ctx.globalCompositeOperation = "destination-out";
    ctx.lineCap = "round";
    ctx.lineJoin = "round";
    ctx.strokeStyle = "rgba(0, 0, 0, 1)";
    ctx.fillStyle = "rgba(0, 0, 0, 1)";
    for (const gesture of eraseGesturePaths.values()) {
      const pts = gesture.points;
      if (!pts.length) continue;
      if (pts.length === 1) {
        ctx.beginPath();
        ctx.arc(
          pts[0].x * w,
          pts[0].y * h,
          gesture.radius * 0.97,
          0,
          Math.PI * 2,
        );
        ctx.fill();
        continue;
      }
      ctx.lineWidth = gesture.radius * 1.95;
      ctx.beginPath();
      ctx.moveTo(pts[0].x * w, pts[0].y * h);
      for (let i = 1; i < pts.length; i++)
        ctx.lineTo(pts[i].x * w, pts[i].y * h);
      ctx.stroke();
    }
    ctx.restore();
  }

  function pointInPixelRect(point, rect) {
    return (
      point.x >= rect.x &&
      point.x <= rect.x + rect.width &&
      point.y >= rect.y &&
      point.y <= rect.y + rect.height
    );
  }

  function inflatePixelRect(rect, pad) {
    return {
      x: rect.x - pad,
      y: rect.y - pad,
      width: rect.width + pad * 2,
      height: rect.height + pad * 2,
    };
  }

  function linesIntersect(a, b, c, d) {
    const ccw = (p1, p2, p3) =>
      (p3.y - p1.y) * (p2.x - p1.x) > (p2.y - p1.y) * (p3.x - p1.x);
    return ccw(a, c, d) !== ccw(b, c, d) && ccw(a, b, c) !== ccw(a, b, d);
  }

  function segmentIntersectsPixelRect(a, b, rect) {
    if (pointInPixelRect(a, rect) || pointInPixelRect(b, rect)) return true;
    const topLeft = { x: rect.x, y: rect.y };
    const topRight = { x: rect.x + rect.width, y: rect.y };
    const bottomRight = { x: rect.x + rect.width, y: rect.y + rect.height };
    const bottomLeft = { x: rect.x, y: rect.y + rect.height };
    return (
      linesIntersect(a, b, topLeft, topRight) ||
      linesIntersect(a, b, topRight, bottomRight) ||
      linesIntersect(a, b, bottomRight, bottomLeft) ||
      linesIntersect(a, b, bottomLeft, topLeft)
    );
  }

  function markEraseChanged(historyEntry = null, redraw = true) {
    if (selectedObjectIds.length) syncSelectionWithPage();
    if (eraserSession) {
      eraserSession.changed = true;
    } else if (historyEntry) {
      pushToHistory(currentPageId(), historyEntry);
      redoHistory[currentPageId()] = [];
      autoSaveLight("Eraser used");
      renderThumbnailsSoon();
    }
    if (redraw) requestEraserRedraw();
  }

  function getObjectRotationInfo(stroke, w, h) {
    const rotation = Number(stroke.rotation) || 0;
    const flipX = stroke.flipX ? -1 : 1;
    const flipY = stroke.flipY ? -1 : 1;
    if (!rotation && flipX === 1 && flipY === 1) return null;
    const bounds = getObjectBounds(stroke, w, h);
    if (!bounds) return null;
    return {
      cx: bounds.x + bounds.width / 2,
      cy: bounds.y + bounds.height / 2,
      rotation,
      flipX,
      flipY,
    };
  }

  // Rotated/flipped shapes, lines and strokes are drawn transformed on screen, but their
  // stored geometry (start/end/points) is always in un-rotated local space. Without this,
  // the eraser hit-tests against the untransformed geometry while the user is touching the
  // visually rotated/flipped object, so it never registers a hit.
  function localizeErasePoint(stroke, point, w, h) {
    const info = getObjectRotationInfo(stroke, w, h);
    if (!info) return point;
    const px = point.x * w;
    const py = point.y * h;
    let x = px - info.cx;
    let y = py - info.cy;
    if (info.rotation) {
      const rad = (-info.rotation * Math.PI) / 180;
      const cos = Math.cos(rad);
      const sin = Math.sin(rad);
      const nx = x * cos - y * sin;
      const ny = x * sin + y * cos;
      x = nx;
      y = ny;
    }
    x *= info.flipX;
    y *= info.flipY;
    return { x: (x + info.cx) / w, y: (y + info.cy) / h };
  }

  const THREE_D_SHAPE_KINDS = [
    "cube",
    "cuboid",
    "sphere",
    "cylinder",
    "cone",
    "frustum",
    "pyramid",
    "prism",
    "hexPrism",
    "octahedron",
    "hemisphere",
    "tetrahedron",
  ];

  // Shapes (both 2D & 3D), images/cutouts/stickers, text objects and lines/arrows
  // are strictly protected from the eraser. The eraser only erases freehand ink/drawing strokes.
  // Shapes and cutouts can be manipulated, moved, or deleted using the selector tool.
  function isEraserProtectedStroke(stroke) {
    if (!stroke) return true;
    if (stroke.locked) return true;
    if (stroke.kind === "image" || stroke.src || stroke.dataUrl) return true;
    if (
      stroke.kind === "shape" ||
      stroke.shape != null ||
      stroke.tool === "shape"
    )
      return true;
    if (stroke.kind === "text" || stroke.text != null) return true;
    if (
      stroke.kind === "line" ||
      stroke.lineStyle != null ||
      stroke.tool === "line"
    )
      return true;
    return false;
  }

  function eraseAt(point, pixelRadius = 24, redraw = true) {
    const strokes = pageStrokes();
    const block = eraserBlockFromSize(pixelRadius);
    const w = drawCanvas.clientWidth;
    const h = drawCanvas.clientHeight;
    let hitAny = false;

    for (let i = strokes.length - 1; i >= 0; i--) {
      const stroke = strokes[i];
      if (isEraserProtectedStroke(stroke)) continue;

      const localPoint = localizeErasePoint(stroke, point, w, h);
      if (!strokeHitTestPixels(stroke, localPoint, block, w, h)) continue;

      hitAny = true;
      if (stroke.points && stroke.points.length > 1) {
        const newStrokes = splitFreehandStroke(stroke, localPoint, block, w, h);
        strokes.splice(i, 1, ...newStrokes);
        markEraseChanged(
          { type: "replace", index: i, oldStroke: stroke, newStrokes },
          false,
        );
        continue;
      }

      if (isStraightLineLikeStroke(stroke)) {
        const newStrokes = splitLineStroke(stroke, localPoint, block, w, h);
        strokes.splice(i, 1, ...newStrokes);
        markEraseChanged(
          { type: "replace", index: i, oldStroke: stroke, newStrokes },
          false,
        );
        continue;
      }

      const removed = [{ index: i, stroke }];
      strokes.splice(i, 1);
      markEraseChanged({ type: "delete", removed }, false);
    }

    if (hitAny) strokesBaseValid = false;
    if (redraw) drawAnnotations();
    return hitAny;
  }

  function splitFreehandStroke(
    stroke,
    point,
    block,
    w = drawCanvas.clientWidth,
    h = drawCanvas.clientHeight,
  ) {
    const chunks = [];
    let current = [];
    const eraseRect = inflatePixelRect(
      eraserPixelRect(point, block, w, h),
      getObjectStrokeWidthPx(stroke, w) * 0.45,
    );

    for (let i = 0; i < stroke.points.length; i++) {
      const p = stroke.points[i];
      const pPx = pointToPixel(p, w, h);
      const hitPoint = pointInPixelRect(pPx, eraseRect);
      const hitSegment =
        i > 0 &&
        segmentIntersectsPixelRect(
          pointToPixel(stroke.points[i - 1], w, h),
          pPx,
          eraseRect,
        );

      if (hitPoint || hitSegment) {
        // Keep every surviving piece: a simplified straight stroke is only two
        // points, so demanding >1 here deleted the whole line on a single cut.
        if (current.length) chunks.push(current);
        current = [];
        if (!hitPoint && hitSegment) current.push(p);
      } else {
        current.push(p);
      }
    }

    if (current.length) chunks.push(current);

    return chunks.map((points) => ({
      ...stroke,
      id: createId("stroke"),
      points,
    }));
  }

  function isStraightLineLikeStroke(stroke) {
    if (!stroke?.start || !stroke?.end) return false;
    if (stroke.kind === "line") return stroke.lineStyle !== "connector";
    return (
      stroke.kind === "shape" &&
      (stroke.shape === "line" || stroke.shape === "arrow")
    );
  }

  function interpolatePoint(a, b, t) {
    return {
      x: a.x + (b.x - a.x) * t,
      y: a.y + (b.y - a.y) * t,
    };
  }

  function createLineSegmentClone(
    stroke,
    start,
    end,
    keepsOriginalStart,
    keepsOriginalEnd,
  ) {
    const clone = {
      ...stroke,
      id: createId("line"),
      kind: "line",
      start,
      end,
    };

    if (stroke.kind === "shape") {
      clone.lineStyle =
        stroke.shape === "arrow" && keepsOriginalEnd ? "arrow" : "straight";
      clone.arrowStart = false;
      clone.arrowEnd = stroke.shape === "arrow" && keepsOriginalEnd;
      delete clone.shape;
    } else {
      if (clone.lineStyle === "arrow") {
        clone.lineStyle = keepsOriginalEnd ? "arrow" : "straight";
        clone.arrowEnd = keepsOriginalEnd;
      }
      if (clone.lineStyle === "double-arrow") {
        clone.lineStyle = "straight";
        clone.arrowStart = keepsOriginalStart;
        clone.arrowEnd = keepsOriginalEnd;
      }
    }

    return clone;
  }

  function splitLineStroke(
    stroke,
    point,
    block,
    w = drawCanvas.clientWidth,
    h = drawCanvas.clientHeight,
  ) {
    const a = pointToPixel(stroke.start, w, h);
    const b = pointToPixel(stroke.end, w, h);
    const p = pointToPixel(point, w, h);
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    const lenSq = dx * dx + dy * dy;
    if (!lenSq) return [];

    const t = Math.max(
      0,
      Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / lenSq),
    );
    const len = Math.sqrt(lenSq);
    const gap = Math.min(
      0.45,
      (Math.max(block.width, block.height) * 0.62) / Math.max(1, len),
    );
    const leftEnd = Math.max(0, t - gap);
    const rightStart = Math.min(1, t + gap);
    const minRatio = Math.min(0.08, 10 / Math.max(1, len));
    const parts = [];

    if (leftEnd > minRatio) {
      parts.push(
        createLineSegmentClone(
          stroke,
          stroke.start,
          interpolatePoint(stroke.start, stroke.end, leftEnd),
          true,
          false,
        ),
      );
    }
    if (1 - rightStart > minRatio) {
      parts.push(
        createLineSegmentClone(
          stroke,
          interpolatePoint(stroke.start, stroke.end, rightStart),
          stroke.end,
          false,
          true,
        ),
      );
    }

    return parts;
  }

  function strokeHitTestPixels(
    stroke,
    point,
    block,
    w = drawCanvas.clientWidth,
    h = drawCanvas.clientHeight,
  ) {
    const eraseRect = inflatePixelRect(
      eraserPixelRect(point, block, w, h),
      getObjectStrokeWidthPx(stroke, w) * 0.5,
    );
    const threshold = Math.max(block.width, block.height) / Math.max(1, w);
    if (isStraightLineLikeStroke(stroke)) {
      return segmentIntersectsPixelRect(
        pointToPixel(stroke.start, w, h),
        pointToPixel(stroke.end, w, h),
        eraseRect,
      );
    }

    if (stroke.points?.length) {
      for (let i = 1; i < stroke.points.length; i++) {
        if (
          segmentIntersectsPixelRect(
            pointToPixel(stroke.points[i - 1], w, h),
            pointToPixel(stroke.points[i], w, h),
            eraseRect,
          )
        )
          return true;
      }
      if (stroke.points.length === 1) {
        return pointInPixelRect(
          pointToPixel(stroke.points[0], w, h),
          eraseRect,
        );
      }
      return false;
    }

    const bounds = getObjectBounds(stroke, w, h);
    if (bounds && rectsIntersect(eraseRect, bounds)) return true;

    return strokeHitTest(stroke, point, threshold, true);
  }

  // `point` is in canvas/world space unless the caller already mapped it into the
  // stroke's un-rotated local space (the eraser does that before splitting).
  function strokeHitTest(stroke, point, threshold, pointIsLocal = false) {
    const viewW = Math.max(1, drawCanvas.clientWidth);
    const viewH = Math.max(1, drawCanvas.clientHeight);
    const localPoint = pointIsLocal
      ? point
      : localizeErasePoint(stroke, point, viewW, viewH);

    if (stroke.kind === "text") {
      const fontHeight = stroke.sizeRatio || 0.025;
      const lines = String(stroke.text || "").split(/\n/).length;
      const width = Math.min(
        0.45,
        Math.max(0.08, String(stroke.text || "").length * fontHeight * 0.42),
      );
      return (
        localPoint.x >= stroke.x - threshold &&
        localPoint.x <= stroke.x + width + threshold &&
        localPoint.y >= stroke.y - threshold &&
        localPoint.y <= stroke.y + fontHeight * 1.35 * lines + threshold
      );
    }

    if (
      (stroke.kind === "shape" ||
        stroke.kind === "line" ||
        stroke.kind === "image") &&
      stroke.start &&
      stroke.end
    ) {
      const w = viewW;
      const h = viewH;
      const localPt = localPoint;
      const minX = Math.min(stroke.start.x, stroke.end.x);
      const maxX = Math.max(stroke.start.x, stroke.end.x);
      const minY = Math.min(stroke.start.y, stroke.end.y);
      const maxY = Math.max(stroke.start.y, stroke.end.y);
      const strokePad = Math.max(
        threshold * 1.35,
        (stroke.sizeRatio || 0.004) * 1.5,
      );

      if (
        localPt.x < minX - strokePad ||
        localPt.x > maxX + strokePad ||
        localPt.y < minY - strokePad ||
        localPt.y > maxY + strokePad
      ) {
        return false;
      }

      if (
        stroke.kind === "line" ||
        stroke.shape === "line" ||
        stroke.shape === "arrow"
      ) {
        return (
          distanceToSegment(localPt, stroke.start, stroke.end) <=
          strokePad * 1.35
        );
      }

      // Images and filled shapes can be clicked anywhere inside
      if (stroke.kind === "image" || hasObjectFill(stroke) || stroke.label) {
        return true;
      }

      // Hollow/unfilled shapes: hit-test near their border/outline so inner nested boxes can be clicked directly!
      if (stroke.shape === "circle" || stroke.shape === "ellipse") {
        const cx = (minX + maxX) / 2;
        const cy = (minY + maxY) / 2;
        const rx = Math.max(0.005, (maxX - minX) / 2);
        const ry = Math.max(0.005, (maxY - minY) / 2);
        const normDist = Math.hypot(
          (localPt.x - cx) / rx,
          (localPt.y - cy) / ry,
        );
        const borderTol = Math.max(0.18, strokePad / Math.min(rx, ry));
        return Math.abs(normDist - 1) <= borderTol;
      }

      if (stroke.shape === "triangle") {
        const p1 = { x: (minX + maxX) / 2, y: minY };
        const p2 = { x: maxX, y: maxY };
        const p3 = { x: minX, y: maxY };
        return (
          distanceToSegment(localPt, p1, p2) <= strokePad * 1.4 ||
          distanceToSegment(localPt, p2, p3) <= strokePad * 1.4 ||
          distanceToSegment(localPt, p3, p1) <= strokePad * 1.4
        );
      }

      const nearLeft = Math.abs(localPt.x - minX) <= strokePad * 1.35;
      const nearRight = Math.abs(localPt.x - maxX) <= strokePad * 1.35;
      const nearTop = Math.abs(localPt.y - minY) <= strokePad * 1.35;
      const nearBottom = Math.abs(localPt.y - maxY) <= strokePad * 1.35;
      return nearLeft || nearRight || nearTop || nearBottom;
    }

    const pts = stroke.points;
    if (!pts || pts.length === 0) return false;
    if (pts.length === 1)
      return Math.hypot(localPoint.x - pts[0].x, localPoint.y - pts[0].y) <= threshold;

    for (let i = 1; i < pts.length; i++) {
      const d = distanceToSegment(localPoint, pts[i - 1], pts[i]);
      if (d <= threshold) return true;
    }

    return false;
  }

  function distanceToSegment(p, a, b) {
    const dx = b.x - a.x;
    const dy = b.y - a.y;

    if (dx === 0 && dy === 0) return Math.hypot(p.x - a.x, p.y - a.y);

    let t = ((p.x - a.x) * dx + (p.y - a.y) * dy) / (dx * dx + dy * dy);
    t = Math.max(0, Math.min(1, t));

    const x = a.x + t * dx;
    const y = a.y + t * dy;

    return Math.hypot(p.x - x, p.y - y);
  }

  function mapObjectPoints(stroke, mapper) {
    if (stroke.points?.length) {
      stroke.points = stroke.points.map((point) => mapper(point));
    }
    if (stroke.start && stroke.end) {
      stroke.start = mapper(stroke.start);
      stroke.end = mapper(stroke.end);
    }
    if (stroke.kind === "text") {
      const next = mapper({ x: stroke.x || 0, y: stroke.y || 0 });
      stroke.x = next.x;
      stroke.y = next.y;
    }
  }

  function getRawObjectPointBounds(stroke) {
    let minX = Infinity,
      minY = Infinity,
      maxX = -Infinity,
      maxY = -Infinity;
    const addPt = (p) => {
      if (!p || !Number.isFinite(p.x) || !Number.isFinite(p.y)) return;
      if (p.x < minX) minX = p.x;
      if (p.x > maxX) maxX = p.x;
      if (p.y < minY) minY = p.y;
      if (p.y > maxY) maxY = p.y;
    };
    if (stroke.points?.length) stroke.points.forEach(addPt);
    if (stroke.start && stroke.end) {
      addPt(stroke.start);
      addPt(stroke.end);
    }
    if (stroke.kind === "text") {
      addPt({ x: stroke.x || 0, y: stroke.y || 0 });
      addPt({
        x: Math.min(1, (stroke.x || 0) + 0.08),
        y: Math.min(1, (stroke.y || 0) + 0.04),
      });
    }
    if (!Number.isFinite(minX)) return null;
    return { minX, minY, maxX, maxY };
  }

  function offsetObject(stroke, dx, dy) {
    if (!Number.isFinite(dx) || !Number.isFinite(dy)) return;
    let safeDx = dx;
    let safeDy = dy;
    const raw = getRawObjectPointBounds(stroke);
    if (raw) {
      if (raw.minX + safeDx < 0) safeDx = -raw.minX;
      if (raw.maxX + safeDx > 1) safeDx = 1 - raw.maxX;
      if (raw.minY + safeDy < 0) safeDy = -raw.minY;
      if (raw.maxY + safeDy > 1) safeDy = 1 - raw.maxY;
    }
    mapObjectPoints(stroke, (point) => ({
      x: clamp01(point.x + safeDx),
      y: clamp01(point.y + safeDy),
    }));
  }

  function moveObjectPixels(stroke, dx, dy) {
    const w = Math.max(1, drawCanvas.clientWidth);
    const h = Math.max(1, drawCanvas.clientHeight);
    offsetObject(stroke, dx / w, dy / h);
  }

  function scaleObject(stroke, sx, sy, anchor) {
    if (!Number.isFinite(sx) || !Number.isFinite(sy)) return;
    mapObjectPoints(stroke, (point) => ({
      x: clamp01(anchor.x + (point.x - anchor.x) * sx),
      y: clamp01(anchor.y + (point.y - anchor.y) * sy),
    }));
    if (stroke.kind === "text") {
      stroke.sizeRatio = Math.max(
        0.004,
        (stroke.sizeRatio || 0.025) * Math.max(Math.abs(sx), Math.abs(sy)),
      );
    }
    if (stroke.labelSizeRatio) {
      stroke.labelSizeRatio = Math.max(
        0.004,
        stroke.labelSizeRatio * Math.max(Math.abs(sx), Math.abs(sy)),
      );
    }
    strokesBaseValid = false;
  }

  function snapshotObjects(ids = selectedObjectIds) {
    const wanted = new Set(ids);
    return pageStrokes()
      .filter((stroke) => wanted.has(stroke.id))
      .map((stroke) => ({ id: stroke.id, stroke: cloneStrokeFast(stroke) }));
  }

  function fastCopyStrokeGeometry(target, source) {
    if (source.points) {
      target.points = source.points.map((p) => ({ x: p.x, y: p.y }));
    }
    if (source.start) target.start = { x: source.start.x, y: source.start.y };
    if (source.end) target.end = { x: source.end.x, y: source.end.y };
    if (source.kind === "text") {
      target.x = source.x;
      target.y = source.y;
    }
    target.rotation = source.rotation;
    target.sizeRatio = source.sizeRatio;
    target.labelSizeRatio = source.labelSizeRatio;
  }

  function restoreObjectSnapshots(snapshots, fullRestore = false) {
    const strokes = pageStrokes();
    const strokeMap = new Map(strokes.map((s) => [s.id, s]));
    for (const item of snapshots) {
      const current = strokeMap.get(item.id);
      // A null snapshot stroke means "this object did not exist yet" — that is
      // how pinned text, images and media record their own insertion. Undo has
      // to delete it; reaching the copy below threw
      // "Cannot read properties of null" and left the history desynced.
      if (!item.stroke) {
        if (current && fullRestore) {
          const index = strokes.findIndex((stroke) => stroke.id === item.id);
          if (index !== -1) strokes.splice(index, 1);
        }
        continue;
      }
      if (!current) {
        // Redo of that same insertion: put the object back.
        if (fullRestore) {
          const revived = cloneStrokeFast(item.stroke);
          strokes.push(revived);
          strokeMap.set(item.id, revived);
        }
        continue;
      }
      if (fullRestore) {
        // Undo/redo has to revert every attribute the snapshot captured
        // (colour, opacity, lock, text), not just the geometry a gesture
        // moved. Re-clone so the history entry keeps its own point arrays.
        for (const key of Object.keys(current)) {
          if (!(key in item.stroke)) delete current[key];
        }
        Object.assign(current, cloneStrokeFast(item.stroke));
      } else {
        fastCopyStrokeGeometry(current, item.stroke);
      }
    }
  }

  function pushEditHistory(before, actionLabel = "Object edited") {
    const ids = before.map((item) => item.id);
    const after = snapshotObjects(ids);
    if (JSON.stringify(before) === JSON.stringify(after)) return false;
    pushToHistory(currentPageId(), { type: "edit", before, after });
    redoHistory[currentPageId()] = [];
    autoSaveLight(actionLabel);
    renderThumbnailsSoon();
    return true;
  }

  // Sync the open editor's controls in place instead of rebuilding its
  // innerHTML — rebuilding destroys the popover that is currently open, which
  // made every swatch / slider change look like it "closed the menu".
  function updateObjectEditorState() {
    if (!objectEditorEl || !objectEditorEl.classList.contains("open")) return;
    const objects = getSelectedObjects();
    if (!objects.length) return;
    const primary = objects[0];
    const fillValue = colorInputValue(getObjectFillColor(primary), "#38bdf8");
    const strokeValue = colorInputValue(
      getObjectStrokeColor(primary),
      primary.kind === "text" ? "#111827" : "#38bdf8",
    );

    const fillDot = objectEditorEl.querySelector(
      '[data-popover="color"] .editor-fill-indicator',
    );
    if (fillDot) fillDot.style.background = fillValue;
    const strokeBox = objectEditorEl.querySelector(
      '[data-popover="stroke"] .editor-stroke-indicator',
    );
    if (strokeBox) strokeBox.style.borderColor = strokeValue;

    const setField = (field, value) => {
      const el = objectEditorEl.querySelector(`[data-editor-field="${field}"]`);
      // Never yank the value out from under a control the user is operating.
      if (el && document.activeElement !== el) el.value = value;
    };
    setField("fillColor", fillValue);
    setField("strokeColor", strokeValue);
    setField("strokeWidth", roundForInput(getObjectStrokeWidthPx(primary)));
    setField("opacity", Math.round((primary.opacity ?? 1) * 100));
  }

  function refreshAfterObjectEdit(updateEditor = true) {
    strokesBaseValid = false;
    syncSelectionWithPage();
    drawAnnotations();
    if (!updateEditor || !objectEditorEl?.classList.contains("open")) return;
    if (objectEditorEl.querySelector(".editor-popover.open"))
      updateObjectEditorState();
    else renderObjectEditor();
  }

  // Live-preview edits from the object editor (colour, width, opacity) mutate
  // the objects in place on every "input" event, so by the time the matching
  // "change" commits, a freshly taken "before" snapshot already equals
  // "after" and nothing lands in the undo stack. This holds the snapshot from
  // the first preview of a gesture so the commit can revert to it.
  let editorFieldGesture = null;

  function applyToSelected(
    mutator,
    allowLocked = false,
    recordHistory = true,
    beforeOverride = null,
  ) {
    const objects = getSelectedObjects();
    if (!objects.length) return false;
    const before =
      beforeOverride || snapshotObjects(objects.map((object) => object.id));
    for (const object of objects) {
      if (object.locked && !allowLocked) continue;
      mutator(object);
    }
    // recordHistory=false is used for live drag/preview updates so a single
    // slider sweep doesn't flood the undo stack; the commit still happens on
    // the matching "change" event.
    const changed = recordHistory ? pushEditHistory(before) : true;
    if (isTempSelectionActive()) {
      if (!recordHistory) pauseTempSelectTimer();
      else startTempSelectTimer(5000);
    }
    refreshAfterObjectEdit();
    return changed;
  }

  function syncShapeControlToTempSelection(
    mutator,
    allowLocked = false,
    recordHistory = true,
  ) {
    if (!isTempSelectionActive()) return false;
    const changed = applyEditorFieldChange(mutator, allowLocked, recordHistory);
    if (isTempSelectionActive()) {
      if (!recordHistory) pauseTempSelectTimer();
      else startTempSelectTimer(5000);
    }
    return changed;
  }

  function objectOrderSnapshot() {
    return pageStrokes().map((stroke) => stroke.id);
  }

  function restoreObjectOrder(order) {
    const strokes = pageStrokes();
    const byId = new Map(strokes.map((stroke) => [stroke.id, stroke]));
    const ordered = [];
    for (const id of order) {
      if (byId.has(id)) ordered.push(byId.get(id));
    }
    for (const stroke of strokes) {
      if (!order.includes(stroke.id)) ordered.push(stroke);
    }
    annotations[currentPageId()] = ordered;
  }

  function pushOrderHistory(beforeOrder) {
    const afterOrder = objectOrderSnapshot();
    if (JSON.stringify(beforeOrder) === JSON.stringify(afterOrder)) return;
    pushToHistory(currentPageId(), {
      type: "order",
      before: beforeOrder,
      after: afterOrder,
    });
    redoHistory[currentPageId()] = [];
    autoSaveLight("Object order changed");
    renderThumbnailsSoon();
  }

  function deleteSelectedObjects() {
    const ids = new Set(selectedObjectIds);
    if (!ids.size) return;
    clearTempSelection(false);
    strokesBaseValid = false;
    const strokes = pageStrokes();
    const removed = [];
    for (let i = strokes.length - 1; i >= 0; i--) {
      if (ids.has(strokes[i].id)) {
        removed.unshift({ index: i, stroke: strokes[i] });
        strokes.splice(i, 1);
      }
    }
    if (!removed.length) return;
    pushToHistory(currentPageId(), { type: "delete", removed });
    redoHistory[currentPageId()] = [];
    for (const entry of removed) {
      const s = entry.stroke;
      if (s && s.mediaKind) {
        const el = mediaElements.get(s.id);
        if (el) {
          try {
            el.pause && el.pause();
          } catch (e) {}
          el.remove();
          mediaElements.delete(s.id);
        }
        if (s.mediaId) releaseMediaUrl(s.mediaId);
      }
    }
    selectedObjectIds = [];
    closeObjectEditor();
    autoSaveLight("Object deleted");
    drawAnnotations();
    renderThumbnailsSoon();
  }

  function cloneObjectsForPaste(sourceObjects, insertOffset = true) {
    const idMap = new Map();
    const groupMap = new Map();
    return sourceObjects.map((source) => {
      const clone = cloneStrokeFast(source);
      idMap.set(source.id, createId(source.kind || source.tool || "object"));
      clone.id = idMap.get(source.id);
      if (clone.groupId) {
        if (!groupMap.has(clone.groupId))
          groupMap.set(clone.groupId, createId("group"));
        clone.groupId = groupMap.get(clone.groupId);
      }
      if (insertOffset) {
        offsetObject(
          clone,
          18 / Math.max(1, drawCanvas.clientWidth),
          18 / Math.max(1, drawCanvas.clientHeight),
        );
      }
      return clone;
    });
  }

  function copySelectedObjects() {
    const objects = getSelectedObjects();
    if (!objects.length) return;
    copiedObjectBundle = clonePageObjectsFast(objects);
    setStatus(objects.length + " object copied");
    renderObjectEditor();
    drawAnnotations();
  }

  function pasteCopiedObjects(actionLabel = "Object pasted") {
    if (!copiedObjectBundle?.length) return;
    const clones = cloneObjectsForPaste(copiedObjectBundle, true);
    pageStrokes().push(...clones);
    pushToHistory(currentPageId(), { type: "add", strokes: clones });
    redoHistory[currentPageId()] = [];
    selectedObjectIds = clones.map((clone) => clone.id);
    strokesBaseValid = false;
    autoSaveLight(actionLabel);
    drawAnnotations();
    renderThumbnailsSoon();
    openObjectEditor();
    setStatus("Object pasted");
  }

  function duplicateSelectedObjects() {
    const objects = getSelectedObjects();
    if (!objects.length) return;
    copiedObjectBundle = clonePageObjectsFast(objects);
    pasteCopiedObjects("Object duplicated");
    setStatus("Object duplicated");
  }

  function moveSelectedBy(dx, dy) {
    applyToSelected((object) => moveObjectPixels(object, dx, dy));
  }

  function resizeSelectedTo(
    widthPx,
    heightPx,
    lockAspect = selectionAspectLocked,
  ) {
    const bounds = getSelectionBounds();
    if (!bounds) return;
    let targetW = Math.max(8, Number(widthPx) || bounds.width);
    let targetH = Math.max(8, Number(heightPx) || bounds.height);
    if (lockAspect) {
      const ratio = bounds.width / Math.max(1, bounds.height);
      if (Math.abs(targetW - bounds.width) >= Math.abs(targetH - bounds.height))
        targetH = targetW / ratio;
      else targetW = targetH * ratio;
    }
    const sx = targetW / Math.max(1, bounds.width);
    const sy = targetH / Math.max(1, bounds.height);
    const anchor = {
      x: (bounds.x + bounds.width / 2) / Math.max(1, drawCanvas.clientWidth),
      y: (bounds.y + bounds.height / 2) / Math.max(1, drawCanvas.clientHeight),
    };
    applyToSelected((object) => scaleObject(object, sx, sy, anchor));
  }

  function rotateSelectedBy(delta) {
    applyToSelected((object) => {
      object.rotation = ((Number(object.rotation) || 0) + delta + 360) % 360;
    });
  }

  function setSelectedRotation(angle) {
    applyToSelected((object) => {
      object.rotation = ((Number(angle) || 0) + 360) % 360;
    });
  }

  function layerSelected(action) {
    const ids = new Set(selectedObjectIds);
    if (!ids.size) return;
    const before = objectOrderSnapshot();
    const strokes = pageStrokes();

    if (action === "front") {
      const selected = strokes.filter((stroke) => ids.has(stroke.id));
      annotations[currentPageId()] = strokes
        .filter((stroke) => !ids.has(stroke.id))
        .concat(selected);
    } else if (action === "back") {
      const selected = strokes.filter((stroke) => ids.has(stroke.id));
      annotations[currentPageId()] = selected.concat(
        strokes.filter((stroke) => !ids.has(stroke.id)),
      );
    } else if (action === "forward") {
      for (let i = strokes.length - 2; i >= 0; i--) {
        if (ids.has(strokes[i].id) && !ids.has(strokes[i + 1].id)) {
          [strokes[i], strokes[i + 1]] = [strokes[i + 1], strokes[i]];
        }
      }
    } else if (action === "backward") {
      for (let i = 1; i < strokes.length; i++) {
        if (ids.has(strokes[i].id) && !ids.has(strokes[i - 1].id)) {
          [strokes[i], strokes[i - 1]] = [strokes[i - 1], strokes[i]];
        }
      }
    }

    pushOrderHistory(before);
    refreshAfterObjectEdit();
  }

  function alignSelected(action) {
    const objects = getSelectedObjects().filter((object) => !object.locked);
    if (objects.length < 2) return;
    const before = snapshotObjects(objects.map((object) => object.id));
    const boundsById = new Map(
      objects.map((object) => [object.id, getObjectBounds(object)]),
    );
    const union = unionBounds([...boundsById.values()]);
    if (!union) return;

    if (action.startsWith("distribute")) {
      const horizontal = action === "distributeH";
      const sorted = [...objects].sort((a, b) => {
        const ba = boundsById.get(a.id);
        const bb = boundsById.get(b.id);
        return horizontal ? ba.x - bb.x : ba.y - bb.y;
      });
      if (sorted.length < 3) return;
      const first = boundsById.get(sorted[0].id);
      const last = boundsById.get(sorted[sorted.length - 1].id);
      const start = horizontal
        ? first.x + first.width / 2
        : first.y + first.height / 2;
      const end = horizontal
        ? last.x + last.width / 2
        : last.y + last.height / 2;
      const gap = (end - start) / (sorted.length - 1);
      sorted.forEach((object, index) => {
        const bounds = boundsById.get(object.id);
        const current = horizontal
          ? bounds.x + bounds.width / 2
          : bounds.y + bounds.height / 2;
        const delta = start + gap * index - current;
        moveObjectPixels(
          object,
          horizontal ? delta : 0,
          horizontal ? 0 : delta,
        );
      });
    } else {
      for (const object of objects) {
        const bounds = boundsById.get(object.id);
        let dx = 0;
        let dy = 0;
        if (action === "left") dx = union.x - bounds.x;
        if (action === "center")
          dx = union.x + union.width / 2 - (bounds.x + bounds.width / 2);
        if (action === "right")
          dx = union.x + union.width - (bounds.x + bounds.width);
        if (action === "top") dy = union.y - bounds.y;
        if (action === "middle")
          dy = union.y + union.height / 2 - (bounds.y + bounds.height / 2);
        if (action === "bottom")
          dy = union.y + union.height - (bounds.y + bounds.height);
        moveObjectPixels(object, dx, dy);
      }
    }

    pushEditHistory(before);
    refreshAfterObjectEdit();
  }

  function groupSelectedObjects() {
    const objects = getSelectedObjects();
    if (objects.length < 2) return;
    const before = snapshotObjects(objects.map((object) => object.id));
    const groupId = createId("group");
    objects.forEach((object) => {
      object.groupId = groupId;
    });
    pushEditHistory(before);
    refreshAfterObjectEdit();
  }

  function ungroupSelectedObjects() {
    applyToSelected((object) => {
      delete object.groupId;
    }, true);
  }

  function resetSelectedStyle() {
    applyToSelected((object) => {
      object.strokeColor = "#38bdf8";
      object.color = object.kind === "text" ? "#111827" : "#38bdf8";
      object.fillColor = "";
      object.opacity = 1;
      object.rotation = 0;
      object.flipX = false;
      object.flipY = false;
      object.lineStyle = object.kind === "line" ? "straight" : object.lineStyle;
      object.arrowStart = false;
      object.arrowEnd = object.kind === "line" && object.lineStyle === "arrow";
      setObjectStrokeWidthPx(object, 5);
      delete object.label;
    }, true);
  }

  function applyStylePreset(preset) {
    applyToSelected((object) => {
      if (preset === "outline") {
        object.fillColor = "";
        object.strokeColor = "#38bdf8";
        object.color = object.kind === "text" ? "#111827" : "#38bdf8";
        object.opacity = 1;
        setObjectStrokeWidthPx(object, 4);
      }
      if (preset === "highlight") {
        object.fillColor = "rgba(250, 204, 21, 0.22)";
        object.strokeColor = "#facc15";
        object.color = "#facc15";
        object.opacity = 0.82;
        setObjectStrokeWidthPx(object, 8);
      }
      if (preset === "glass") {
        object.fillColor = "rgba(125, 211, 252, 0.18)";
        object.strokeColor = "#7dd3fc";
        object.color = "#7dd3fc";
        object.opacity = 0.86;
        setObjectStrokeWidthPx(object, 3);
      }
      if (preset === "marker") {
        object.fillColor = "";
        object.strokeColor = "#22d3ee";
        object.color = "#22d3ee";
        object.opacity = 0.74;
        object.brush = "marker";
        setObjectStrokeWidthPx(object, 14);
      }
      if (preset === "board") {
        object.fillColor = "";
        object.strokeColor = "#f8fafc";
        object.color = "#f8fafc";
        object.opacity = 1;
        setObjectStrokeWidthPx(object, 5);
      }
    }, true);
  }

  function colorInputValue(value, fallback = "#38bdf8") {
    const color = String(value || "").trim();
    return /^#[0-9a-f]{6}$/i.test(color) ? color : fallback;
  }

  function isLineLikeObject(object) {
    return (
      object?.kind === "line" ||
      object?.shape === "line" ||
      object?.shape === "arrow"
    );
  }

  function renderColorSwatches(kind) {
    return editorPresetColors
      .map(
        (color) =>
          `<button type="button" class="editor-swatch" data-${kind}-preset="${color}" aria-label="${kind} ${color}" style="background:${color}"></button>`,
      )
      .join("");
  }

  function ensureObjectEditor() {
    if (objectEditorEl) {
      if (objectEditorEl.parentElement !== document.body) {
        document.body.appendChild(objectEditorEl);
      }
      return objectEditorEl;
    }

    objectEditorEl = document.createElement("section");
    objectEditorEl.id = "objectEditToolbar";
    objectEditorEl.className = "object-editor";
    document.body.appendChild(objectEditorEl);
    objectEditorEl.addEventListener("pointerdown", (event) =>
      event.stopPropagation(),
    );
    return objectEditorEl;
  }

  function closeObjectEditor() {
    if (typeof updateDrawOverImageBtn === "function") updateDrawOverImageBtn();
    if (!objectEditorEl) return;
    objectEditorEl.classList.remove("open");
    closeEditorPopovers();
  }

  function positionObjectEditor() {
    if (!objectEditorEl || !objectEditorEl.classList.contains("open")) return;
    if (typeof positionMediaOverlays === "function") positionMediaOverlays();
    const bounds = getSelectionBounds();
    if (!bounds) return;

    const canvasRect = drawCanvas.getBoundingClientRect();
    const scaleX = canvasRect.width / Math.max(1, drawCanvas.clientWidth);
    const scaleY = canvasRect.height / Math.max(1, drawCanvas.clientHeight);

    // Convert selection bounds to exact screen/viewport pixels
    const boxLeft = canvasRect.left + bounds.x * scaleX;
    const boxTop = canvasRect.top + bounds.y * scaleY;
    const boxWidth = bounds.width * scaleX;
    const boxHeight = bounds.height * scaleY;
    const boxBottom = boxTop + boxHeight;
    const boundsCenterX = boxLeft + boxWidth / 2;

    const toolbarWidth = objectEditorEl.offsetWidth || 260;
    const toolbarHeight = objectEditorEl.offsetHeight || 46;

    // Anchor at bottom-center of the selection bounding box:
    // left = boundsCenterX - toolbarWidth / 2, top = boundsBottom + 14
    let left = boundsCenterX - toolbarWidth / 2;
    if (left + toolbarWidth > window.innerWidth - 12) {
      left = window.innerWidth - toolbarWidth - 12;
    }
    if (left < 12) left = 12;

    // Default: 14px directly below the bottom of the bounding box
    let top = boxBottom + 14;
    // If not enough space below, flip above the bounding box: boundsTop - toolbarHeight - 14
    if (top + toolbarHeight > window.innerHeight - 12) {
      const topAbove = boxTop - toolbarHeight - 14;
      if (topAbove >= 12) {
        top = topAbove;
      } else {
        top = Math.max(12, window.innerHeight - toolbarHeight - 12);
      }
    }

    objectEditorEl.style.setProperty("position", "fixed", "important");
    objectEditorEl.style.setProperty(
      "left",
      Math.round(left) + "px",
      "important",
    );
    objectEditorEl.style.setProperty(
      "top",
      Math.round(top) + "px",
      "important",
    );
    objectEditorEl.style.setProperty("right", "auto", "important");
    objectEditorEl.style.setProperty("bottom", "auto", "important");
    objectEditorEl.style.setProperty("transform", "none", "important");

    // Keep any open editor popovers anchored smartly relative to horizontal toolbar
    const openPopover = objectEditorEl.querySelector(".editor-popover.open");
    if (openPopover) {
      const openKey = openPopover.id.replace("popover-", "");
      const anchor = objectEditorEl.querySelector(`[data-popover="${openKey}"]`);
      if (anchor) positionEditorPopover(openPopover, anchor, objectEditorEl);
    }
  }

  function openObjectEditor() {
    if (typeof updateDrawOverImageBtn === "function") updateDrawOverImageBtn();
    const objects = getSelectedObjects();
    if (!objects.length) return;
    closePopovers();
    ensureObjectEditor();
    renderObjectEditor();
    objectEditorEl.classList.add("open");
    positionObjectEditor();
    requestAnimationFrame(positionObjectEditor);
  }

  function closeEditorPopovers(exceptId = "") {
    const popovers = document.querySelectorAll(".editor-popover.open");
    popovers.forEach((p) => {
      if (p.id !== `popover-${exceptId}`) p.classList.remove("open");
    });
    if (objectEditorEl) {
      objectEditorEl.querySelectorAll("[data-popover]").forEach((btn) => {
        btn.classList.toggle("active", btn.dataset.popover === exceptId);
      });
    }
  }

  // Anchor an object-editor popover above or below the horizontal editor toolbar,
  // centered on the clicked icon with the pointer arrow aimed at that icon.
  function positionEditorPopover(popover, button, editor) {
    if (!popover || !button || !editor) return;
    const pw = popover.offsetWidth || 240;
    const ph = popover.offsetHeight || 180;
    const bRect = button.getBoundingClientRect();
    const eRect = editor.getBoundingClientRect();
    const gap = 10;

    // Horizontally center popover over the clicked button
    let targetLeft = bRect.left + bRect.width / 2 - pw / 2;
    targetLeft = Math.max(10, Math.min(targetLeft, window.innerWidth - pw - 10));

    // By default, open ABOVE the horizontal bar
    let targetTop = eRect.top - ph - gap;
    let arrowAtBottom = true;

    // If not enough room above, flip BELOW the bar
    if (targetTop < 10) {
      targetTop = eRect.bottom + gap;
      arrowAtBottom = false;
      if (targetTop + ph > window.innerHeight - 10) {
        targetTop = Math.max(10, window.innerHeight - ph - 10);
      }
    }

    popover.classList.toggle("flip-down", !arrowAtBottom);
    popover.classList.toggle("flip-up", arrowAtBottom);

    popover.style.left = "0px";
    popover.style.top = "0px";
    const refRect = popover.getBoundingClientRect();
    const originX = refRect.left;
    const originY = refRect.top;

    popover.style.left = Math.round(targetLeft - originX) + "px";
    popover.style.top = Math.round(targetTop - originY) + "px";

    const arrowX = Math.max(
      16,
      Math.min(pw - 16, Math.round(bRect.left + bRect.width / 2 - targetLeft)),
    );
    popover.style.setProperty("--arrow-x", arrowX + "px");
  }

  function renderObjectEditor() {
    const editor = ensureObjectEditor();
    const objects = getSelectedObjects();
    if (!objects.length) {
      closeObjectEditor();
      return;
    }
    const primary = objects[0];
    const lockedCount = objects.filter((object) => object.locked).length;
    const allGrouped =
      objects.length > 0 && objects.every((object) => object.groupId);
    const fillValue = colorInputValue(getObjectFillColor(primary), "#38bdf8");
    const strokeValue = colorInputValue(
      getObjectStrokeColor(primary),
      primary.kind === "text" ? "#111827" : "#38bdf8",
    );
    const opacity = Math.round((primary.opacity ?? 1) * 100);
    const strokeWidth = roundForInput(getObjectStrokeWidthPx(primary));
    const hasFreehandSelection = selectedFreehandStrokes().length > 0;

    editor.innerHTML = `
        <div class="editor-drag-handle" title="Drag to move"><i data-lucide="grip-vertical"></i></div>
        ${objects.length > 1 ? '<div class="editor-multi-indicator">' + objects.length + " selected</div>" : ""}
        <button type="button" class="editor-icon-btn" data-popover="stroke" title="Stroke / Text Color" aria-label="Stroke / Text Color">
          <span class="editor-color-indicator editor-stroke-indicator" style="background:${strokeValue}; border: 2px solid rgba(255, 255, 255, 0.85);"></span>
        </button>
        <button type="button" class="editor-icon-btn" data-popover="color" title="Fill Color" aria-label="Fill Color">
          <span class="editor-color-indicator editor-fill-indicator" style="background:${fillValue ? fillValue : "transparent"}; ${!fillValue ? "border: 2px dashed rgba(255, 255, 255, 0.7);" : "border: 2px solid rgba(255, 255, 255, 0.85);"}"></span>
        </button>
        <button type="button" class="editor-icon-btn" data-popover="width" title="Stroke Width" aria-label="Stroke Width"><i data-lucide="baseline"></i></button>
        <div class="editor-divider"></div>
        <button type="button" class="editor-icon-btn" data-editor-action="duplicate" title="Clone / Duplicate" aria-label="Clone / Duplicate"><i data-lucide="copy-plus"></i></button>
        <button type="button" class="editor-icon-btn" data-popover="more" title="More Options (Flip, Order, Group, Lock)" aria-label="More Options"><i data-lucide="more-horizontal"></i></button>
        <div class="editor-divider"></div>
        <button type="button" class="editor-icon-btn danger" data-editor-action="delete" title="Delete" aria-label="Delete"><i data-lucide="trash-2"></i></button>

        <div class="editor-popover" id="popover-stroke">
          <h4 class="editor-popover-title">Stroke / Text Color</h4>
          <div class="editor-swatches">${renderColorSwatches("stroke")}</div>
          <div class="editor-row">Custom <input type="color" data-editor-field="strokeColor" value="${strokeValue}"></div>
        </div>

        <div class="editor-popover" id="popover-color">
          <h4 class="editor-popover-title">Fill Color</h4>
          <div class="editor-swatches">
            <button type="button" class="editor-swatch editor-transparent" data-editor-action="fill-transparent" aria-label="Transparent"></button>
            ${renderColorSwatches("fill")}
          </div>
          <div class="editor-row">Custom <input type="color" data-editor-field="fillColor" value="${fillValue}"></div>
        </div>

        <div class="editor-popover" id="popover-width">
          <h4 class="editor-popover-title">Stroke Width & Size</h4>
          <div class="editor-grid three">
            <button type="button" class="editor-btn" data-editor-action="stroke-thin">Thin</button>
            <button type="button" class="editor-btn" data-editor-action="stroke-medium">Med</button>
            <button type="button" class="editor-btn" data-editor-action="stroke-thick">Thick</button>
          </div>
          <div class="editor-row"><input type="range" class="pb-slider" data-editor-field="strokeWidth" min="1" max="44" value="${strokeWidth}"></div>
          <h4 class="editor-popover-title" style="margin-top:6px">Scale Object</h4>
          <div class="editor-grid two">
            <button type="button" class="editor-btn" data-editor-action="scale-down"><i data-lucide="zoom-out"></i>Smaller</button>
            <button type="button" class="editor-btn" data-editor-action="scale-up"><i data-lucide="zoom-in"></i>Larger</button>
          </div>
        </div>

        <div class="editor-popover" id="popover-more">
          <h4 class="editor-popover-title">Flip & Order</h4>
          <div class="editor-grid two">
            <button type="button" class="editor-btn" data-editor-action="flip-h"><i data-lucide="flip-horizontal"></i>Flip H</button>
            <button type="button" class="editor-btn" data-editor-action="flip-v"><i data-lucide="flip-vertical"></i>Flip V</button>
            <button type="button" class="editor-btn" data-editor-action="front"><i data-lucide="bring-to-front"></i>Front</button>
            <button type="button" class="editor-btn" data-editor-action="back"><i data-lucide="send-to-back"></i>Back</button>
            <button type="button" class="editor-btn" data-editor-action="forward"><i data-lucide="arrow-up-from-line"></i>Up</button>
            <button type="button" class="editor-btn" data-editor-action="backward"><i data-lucide="arrow-down-to-line"></i>Down</button>
          </div>

          <h4 class="editor-popover-title">Group & Lock</h4>
          <div class="editor-grid two">
            <button type="button" class="editor-btn" data-editor-action="${allGrouped ? "ungroup" : "group"}"><i data-lucide="${allGrouped ? "ungroup" : "group"}"></i>${allGrouped ? "Ungroup" : "Group"}</button>
            <button type="button" class="editor-btn" data-editor-action="lock"><i data-lucide="${lockedCount ? "unlock" : "lock"}"></i>${lockedCount ? "Unlock" : "Lock"}</button>
            <button type="button" class="editor-btn" data-editor-action="copy"><i data-lucide="copy"></i>Copy</button>
            <button type="button" class="editor-btn" data-editor-action="paste"><i data-lucide="clipboard-paste"></i>Paste</button>
          </div>

          <h4 class="editor-popover-title">Rotate & Move</h4>
          <div class="editor-grid two">
            <button type="button" class="editor-btn" data-editor-action="rotate-left"><i data-lucide="rotate-ccw"></i>−15°</button>
            <button type="button" class="editor-btn" data-editor-action="rotate-right"><i data-lucide="rotate-cw"></i>+15°</button>
            <button type="button" class="editor-btn" data-editor-action="move-up"><i data-lucide="arrow-up"></i>Up</button>
            <button type="button" class="editor-btn" data-editor-action="move-down"><i data-lucide="arrow-down"></i>Down</button>
            <button type="button" class="editor-btn" data-editor-action="move-left"><i data-lucide="arrow-left"></i>Left</button>
            <button type="button" class="editor-btn" data-editor-action="move-right"><i data-lucide="arrow-right"></i>Right</button>
          </div>

          <h4 class="editor-popover-title">Opacity</h4>
          <div class="editor-row"><input type="range" class="pb-slider" data-editor-field="opacity" min="10" max="100" value="${opacity}"></div>

          ${objects.length > 1 ? `
          <h4 class="editor-popover-title">Align</h4>
          <div class="editor-grid three">
            <button type="button" class="editor-btn" data-editor-action="align-left"><i data-lucide="align-start-vertical"></i>Left</button>
            <button type="button" class="editor-btn" data-editor-action="align-center"><i data-lucide="align-center-horizontal"></i>Mid</button>
            <button type="button" class="editor-btn" data-editor-action="align-right"><i data-lucide="align-end-vertical"></i>Right</button>
            <button type="button" class="editor-btn" data-editor-action="align-top"><i data-lucide="align-start-horizontal"></i>Top</button>
            <button type="button" class="editor-btn" data-editor-action="align-middle"><i data-lucide="align-center-vertical"></i>Mid</button>
            <button type="button" class="editor-btn" data-editor-action="align-bottom"><i data-lucide="align-end-horizontal"></i>Base</button>
          </div>
          <div class="editor-grid two">
            <button type="button" class="editor-btn" data-editor-action="distribute-h"><i data-lucide="align-horizontal-distribute-center"></i>Spread X</button>
            <button type="button" class="editor-btn" data-editor-action="distribute-v"><i data-lucide="align-vertical-distribute-center"></i>Spread Y</button>
          </div>` : ""}

          ${hasFreehandSelection ? '<div class="editor-grid one" style="margin-top:4px"><button type="button" class="editor-btn" data-editor-action="ink-to-text"><i data-lucide="type"></i>Ink → Text</button></div>' : ""}
        </div>
      `;

    makeDraggable(editor, editor.querySelector(".editor-drag-handle"));
    attachObjectEditorHandlers(editor);
    refreshIcons();
  }

  function attachObjectEditorHandlers(editor) {
    // Styling actions keep their popover open so the user can try several
    // colours / widths in a row and see the canvas update live.
    const keepOpenActions = [
      "front",
      "back",
      "forward",
      "backward",
      "lock",
      "group",
      "ungroup",
      "flip-h",
      "flip-v",
      "move-left",
      "move-right",
      "move-up",
      "move-down",
      "fill-transparent",
      "stroke-thin",
      "stroke-medium",
      "stroke-thick",
      "scale-up",
      "scale-down",
      "rotate-left",
      "rotate-right",
    ];

    editor.querySelectorAll("[data-editor-action]").forEach((button) => {
      button.onclick = () => {
        handleObjectEditorAction(button.dataset.editorAction);
        if (!keepOpenActions.includes(button.dataset.editorAction)) {
          closeEditorPopovers();
        }
      };
    });

    // Ensure live slider progress fill on popover sliders
    editor.querySelectorAll('.editor-popover input[type="range"]').forEach((slider) => {
      updateSliderProgress(slider);
      slider.addEventListener("input", () => updateSliderProgress(slider));
      slider.addEventListener("change", () => updateSliderProgress(slider));
    });

    editor.querySelectorAll("[data-popover]").forEach((button) => {
      button.onclick = (e) => {
        e.stopPropagation();
        const popover = editor.querySelector(
          `#popover-${button.dataset.popover}`,
        );
        if (!popover) return;
        if (popover.classList.contains("open")) {
          popover.classList.remove("open");
          button.classList.remove("active");
          return;
        }
        closeEditorPopovers(button.dataset.popover);
        popover.classList.add("open");
        button.classList.add("active");
        positionEditorPopover(popover, button, editor);
      };
    });

    editor.querySelectorAll("[data-fill-preset]").forEach((button) => {
      button.onclick = () => {
        const color = button.dataset.fillPreset;
        applyToSelected((object) => {
          object.fillColor = color;
        });
      };
    });

    editor.querySelectorAll("[data-stroke-preset]").forEach((button) => {
      button.onclick = () => {
        const color = button.dataset.strokePreset;
        applyToSelected((object) => {
          object.strokeColor = color;
          object.color = color;
          if (object.kind === "text") object.textColor = color;
        }, true);
      };
    });

    editor.querySelectorAll("[data-editor-field]").forEach((input) => {
      const field = input.dataset.editorField;
      // "input" gives a live preview without touching the undo stack; the
      // matching "change" commits one history entry when the user releases.
      input.oninput = () => handleObjectEditorField(field, input, false);
      input.onchange = () => handleObjectEditorField(field, input, true);
    });
  }

  function normalizeSelectedLines(mutator) {
    applyToSelected((object) => {
      if (!isLineLikeObject(object)) return;
      if (object.kind === "shape") {
        object.kind = "line";
        object.lineStyle = object.shape === "arrow" ? "arrow" : "straight";
        delete object.shape;
      }
      mutator(object);
    });
  }

  function applyEditorFieldChange(mutator, allowLocked, recordHistory) {
    const ids = getSelectedObjects().map((object) => object.id);
    const sameGesture =
      editorFieldGesture &&
      editorFieldGesture.ids.length === ids.length &&
      editorFieldGesture.ids.every((id, index) => id === ids[index]);
    if (!recordHistory) {
      if (!sameGesture) {
        editorFieldGesture = { ids, snapshot: snapshotObjects(ids) };
      }
      return applyToSelected(mutator, allowLocked, false);
    }
    const before = sameGesture ? editorFieldGesture.snapshot : null;
    editorFieldGesture = null;
    return applyToSelected(mutator, allowLocked, true, before);
  }

  function handleObjectEditorField(field, input, recordHistory = true) {
    const value =
      input.type === "number" || input.type === "range"
        ? Number(input.value)
        : input.value;

    if (field === "fillColor") {
      applyEditorFieldChange(
        (object) => {
          object.fillColor = value;
        },
        false,
        recordHistory,
      );
      return;
    }

    if (field === "strokeColor") {
      applyEditorFieldChange(
        (object) => {
          object.strokeColor = value;
          object.color = value;
          if (object.kind === "text") object.textColor = value;
        },
        true,
        recordHistory,
      );
      return;
    }

    if (field === "strokeWidth") {
      applyEditorFieldChange(
        (object) => setObjectStrokeWidthPx(object, value),
        false,
        recordHistory,
      );
      return;
    }

    if (field === "opacity") {
      applyEditorFieldChange(
        (object) => {
          object.opacity = Math.max(0.1, Math.min(1, value / 100));
        },
        true,
        recordHistory,
      );
      return;
    }

    if (field === "posX" || field === "posY") {
      const bounds = getSelectionBounds();
      if (!bounds) return;
      moveSelectedBy(
        field === "posX" ? value - bounds.x : 0,
        field === "posY" ? value - bounds.y : 0,
      );
      return;
    }

    if (field === "width" || field === "height") {
      const bounds = getSelectionBounds();
      if (!bounds) return;
      resizeSelectedTo(
        field === "width" ? value : bounds.width,
        field === "height" ? value : bounds.height,
      );
      return;
    }

    if (field === "rotation") {
      setSelectedRotation(value);
      return;
    }

    if (field === "labelText") {
      applyToSelected((object) => {
        if (object.kind === "text") object.text = value;
        else object.label = value;
      }, true);
      return;
    }

    if (field === "labelSize") {
      applyToSelected((object) => {
        if (object.kind === "text")
          object.sizeRatio =
            Math.max(8, value) / Math.max(1, drawCanvas.clientWidth);
        else
          object.labelSizeRatio =
            Math.max(8, value) / Math.max(1, drawCanvas.clientWidth);
      }, true);
      return;
    }

    if (field === "labelColor") {
      applyToSelected((object) => {
        if (object.kind === "text") {
          object.textColor = value;
          object.color = value;
        } else {
          object.labelColor = value;
        }
      }, true);
    }
  }

  function handleObjectEditorAction(action) {
    if (!action) return;

    if (action === "fill-transparent")
      applyToSelected((object) => {
        object.fillColor = "";
      });
    if (action === "stroke-thin")
      applyToSelected((object) => setObjectStrokeWidthPx(object, 2));
    if (action === "stroke-medium")
      applyToSelected((object) => setObjectStrokeWidthPx(object, 6));
    if (action === "stroke-thick")
      applyToSelected((object) => setObjectStrokeWidthPx(object, 14));

    if (action === "scale-up") {
      const bounds = getSelectionBounds();
      if (bounds) {
        resizeSelectedTo(bounds.width * 1.15, bounds.height * 1.15);
        refreshAfterObjectEdit();
        if (selectedObjectIds.length) {
          openObjectEditor();
          positionObjectEditor();
        }
      }
    }
    if (action === "scale-down") {
      const bounds = getSelectionBounds();
      if (bounds) {
        resizeSelectedTo(
          Math.max(16, bounds.width * 0.85),
          Math.max(16, bounds.height * 0.85),
        );
        refreshAfterObjectEdit();
        if (selectedObjectIds.length) {
          openObjectEditor();
          positionObjectEditor();
        }
      }
    }

    if (action === "copy") copySelectedObjects();
    if (action === "paste") pasteCopiedObjects();
    if (action === "duplicate") duplicateSelectedObjects();
    if (action === "delete") {
      deleteSelectedObjects();
    }
    if (action === "ink-to-text") {
      convertSelectedInkToText("eng");
    }

    if (action === "move-left") moveSelectedBy(-10, 0);
    if (action === "move-right") moveSelectedBy(10, 0);
    if (action === "move-up") moveSelectedBy(0, -10);
    if (action === "move-down") moveSelectedBy(0, 10);

    if (action === "rotate-left") rotateSelectedBy(-15);
    if (action === "rotate-right") rotateSelectedBy(15);
    if (action === "rotate-left" || action === "rotate-right") {
      refreshAfterObjectEdit();
      if (selectedObjectIds.length) {
        openObjectEditor();
        positionObjectEditor();
      }
    }

    if (["front", "back", "forward", "backward"].includes(action))
      layerSelected(action);

    if (action === "line-solid")
      normalizeSelectedLines((object) => {
        object.lineStyle = "straight";
        object.arrowStart = false;
        object.arrowEnd = false;
      });
    if (action === "line-dashed")
      normalizeSelectedLines((object) => {
        object.lineStyle = "dashed";
      });
    if (action === "line-dotted")
      normalizeSelectedLines((object) => {
        object.lineStyle = "dotted";
      });
    if (action === "arrow-start")
      normalizeSelectedLines((object) => {
        object.arrowStart = !object.arrowStart;
        if (!object.lineStyle || object.lineStyle === "arrow")
          object.lineStyle = "straight";
      });
    if (action === "arrow-end")
      normalizeSelectedLines((object) => {
        object.arrowEnd = !(object.arrowEnd || object.lineStyle === "arrow");
        if (!object.lineStyle || object.lineStyle === "arrow")
          object.lineStyle = "straight";
      });
    if (action === "double-arrow")
      normalizeSelectedLines((object) => {
        object.lineStyle = "double-arrow";
        object.arrowStart = true;
        object.arrowEnd = true;
      });

    if (action === "flip-h")
      applyToSelected((object) => {
        object.flipX = !object.flipX;
      });
    if (action === "flip-v")
      applyToSelected((object) => {
        object.flipY = !object.flipY;
      });
    if (action === "lock")
      applyToSelected((object) => {
        object.locked = !object.locked;
      }, true);
    if (action === "group") groupSelectedObjects();
    if (action === "ungroup") ungroupSelectedObjects();

    if (action === "align-left") alignSelected("left");
    if (action === "align-center") alignSelected("center");
    if (action === "align-right") alignSelected("right");
    if (action === "align-top") alignSelected("top");
    if (action === "align-middle") alignSelected("middle");
    if (action === "align-bottom") alignSelected("bottom");
    if (action === "distribute-h") alignSelected("distributeH");
    if (action === "distribute-v") alignSelected("distributeV");

    if (action === "label-bold")
      applyToSelected((object) => {
        if (object.kind === "text") object.bold = !object.bold;
        else object.labelBold = !object.labelBold;
      }, true);
    if (action === "label-italic")
      applyToSelected((object) => {
        if (object.kind === "text") object.italic = !object.italic;
        else object.labelItalic = !object.labelItalic;
      }, true);
    if (action === "label-align-left")
      applyToSelected((object) => {
        if (object.kind === "text") object.textAlign = "left";
        else object.labelAlign = "left";
      }, true);
    if (action === "label-align-center")
      applyToSelected((object) => {
        if (object.kind === "text") object.textAlign = "center";
        else object.labelAlign = "center";
      }, true);

    if (action.startsWith("preset-"))
      applyStylePreset(action.replace("preset-", ""));
    if (action === "reset-style") resetSelectedStyle();

    if (objectEditorEl?.classList.contains("open")) {
      // Rebuilding keeps structural state correct (lock/group labels, multi
      // count, Ink → Text availability) but wipes the popover DOM, so restore
      // and re-anchor whichever popover the user was working in.
      const openPopover = objectEditorEl.querySelector(".editor-popover.open");
      const openKey = openPopover ? openPopover.id.replace("popover-", "") : "";
      renderObjectEditor();
      if (openKey) {
        const popover = objectEditorEl.querySelector(`#popover-${openKey}`);
        const anchor = objectEditorEl.querySelector(
          `[data-popover="${openKey}"]`,
        );
        if (popover && anchor) {
          popover.classList.add("open");
          anchor.classList.add("active");
          positionEditorPopover(popover, anchor, objectEditorEl);
        }
      }
      positionObjectEditor();
    }
  }

  function undo() {
    clearTempSelection(false);
    strokesBaseValid = false;

    const pageId = currentPageId();
    const h = pageHistory(pageId).pop();
    if (!h) return;

    const strokes = pageStrokes(pageId);

    if (h.type === "add") {
      const added = h.strokes || (h.stroke ? [h.stroke] : []);
      const ids = new Set(added.map((stroke) => stroke.id));
      for (let i = strokes.length - 1; i >= 0; i--) {
        if (ids.has(strokes[i].id)) strokes.splice(i, 1);
      }
    }

    if (h.type === "delete") {
      const sorted = [...h.removed].sort((a, b) => a.index - b.index);
      for (const item of sorted) strokes.splice(item.index, 0, item.stroke);
    }

    if (h.type === "replace") {
      const ids = new Set(h.newStrokes.map((stroke) => stroke.id));
      for (let i = strokes.length - 1; i >= 0; i--) {
        if (ids.has(strokes[i].id)) strokes.splice(i, 1);
      }
      strokes.splice(h.index, 0, h.oldStroke);
    }

    if (h.type === "edit") {
      restoreObjectSnapshots(h.before, true);
    }

    if (h.type === "order") {
      restoreObjectOrder(h.before);
    }

    if (h.type === "snapshot") {
      annotations[pageId] = clonePageObjectsFast(h.before);
    }

    pageRedo(pageId).push(h);
    autoSaveLight("Undo performed", pageId);
    syncSelectionWithPage();
    drawAnnotations();
    if (objectEditorEl?.classList.contains("open")) renderObjectEditor();
    renderThumbnailsSoon();
  }

  function redo() {
    clearTempSelection(false);
    strokesBaseValid = false;

    const pageId = currentPageId();
    const h = pageRedo(pageId).pop();
    if (!h) return;

    const strokes = pageStrokes(pageId);

    if (h.type === "add") {
      const added = h.strokes || (h.stroke ? [h.stroke] : []);
      strokes.push(...added);
    }

    if (h.type === "delete") {
      const ids = new Set(h.removed.map((item) => item.stroke.id));
      for (let i = strokes.length - 1; i >= 0; i--) {
        if (ids.has(strokes[i].id)) strokes.splice(i, 1);
      }
    }

    if (h.type === "replace") {
      const index = strokes.findIndex((stroke) => stroke.id === h.oldStroke.id);
      if (index !== -1) strokes.splice(index, 1, ...h.newStrokes);
    }

    if (h.type === "edit") {
      restoreObjectSnapshots(h.after, true);
    }

    if (h.type === "order") {
      restoreObjectOrder(h.after);
    }

    if (h.type === "snapshot") {
      annotations[pageId] = clonePageObjectsFast(h.after);
    }

    pageHistory(pageId).push(h);
    autoSaveLight("Redo performed", pageId);
    syncSelectionWithPage();
    drawAnnotations();
    if (objectEditorEl?.classList.contains("open")) renderObjectEditor();
    renderThumbnailsSoon();
  }

  let autoSaveTimer = null;
  const pendingSlideSaves = new Map();

  function autoSaveLight(actionLabel = "Auto saved", pageId = currentPageId()) {
    if (!pageId) return;
    pendingSlideSaves.set(pageId, actionLabel || "Auto saved");
    scheduleLocalBoardAutosave(actionLabel || "Auto saved");
    if (typeof updateSaveStatus === "function")
      updateSaveStatus("annotations_saving");
    clearTimeout(autoSaveTimer);
    // Use longer autosave debounce in performance mode to reduce IndexedDB write frequency
    const isLowRAM = (navigator.deviceMemory || 4) <= 4;
    const delay = isPerfMode() || isLowRAM ? 8000 : 2500; // Perf: longer debounce = fewer IndexedDB writes
    autoSaveTimer = setTimeout(() => {
      // Perf: use idle callback if available to avoid blocking main thread
      if (typeof requestIdleCallback !== "undefined") {
        requestIdleCallback(() => flushAutoSaveNow(), { timeout: 3000 });
      } else {
        flushAutoSaveNow();
      }
    }, delay);
  }

  async function flushAutoSaveNow() {
    clearTimeout(autoSaveTimer);
    autoSaveTimer = null;
    if (!pageItems.length && !pendingSlideSaves.size) return;

    const entries = [...pendingSlideSaves.entries()];
    pendingSlideSaves.clear();

    try {
      await saveClassSession({ silent: true });
      for (const [pageId, label] of entries) {
        await saveSlideVersion(label, pageId, {
          silent: true,
          updatePanel: false,
        });
      }
      if (
        !document.getElementById("historyPanel")?.classList.contains("hidden")
      ) {
        renderHistoryPanel();
      }
      await flushLocalPersistenceNow();
    } catch (e) {
      console.error(e);
      if (typeof updateSaveStatus === "function")
        updateSaveStatus(
          e.code === "OFFLINE" ? "offline" : "INFI-CLOUD_failed",
        );
    }
  }

  async function changePage(delta) {
    if (!pageItems.length) return;

    const next = currentIndex + delta;
    if (next < 0 || next >= pageItems.length) return;

    const leavingPageId = currentPageId();

    // In performance mode, don't block page change on autosave — fire it async
    if (isPerfMode()) {
      flushAutoSaveNow().catch(() => {});
    } else {
      await flushAutoSaveNow();
    }

    if (leavingPageId) {
      if (!isPerfMode()) {
        await saveSlideVersion("Page changed", leavingPageId, {
          silent: true,
          updatePanel: false,
        });
        await flushLocalPersistenceNow();
      } else {
        saveSlideVersion("Page changed", leavingPageId, {
          silent: true,
          updatePanel: false,
        }).catch(() => {});
      }
    }
    clearTempSelection(false);
    selectedObjectIds = [];
    closeObjectEditor();
    currentIndex = next;
    await renderCurrentPage();
    saveClassSession({ silent: true, flushLocal: !isPerfMode() }).catch(
      () => {},
    );
  }

  async function goToPage(index) {
    if (index < 0 || index >= pageItems.length) return;
    const leavingPageId = currentPageId();

    // In performance mode, don't block page navigation on save operations
    if (isPerfMode()) {
      flushAutoSaveNow().catch(() => {});
    } else {
      await flushAutoSaveNow();
    }

    if (leavingPageId && leavingPageId !== pageItems[index]?.id) {
      if (!isPerfMode()) {
        await saveSlideVersion("Page changed", leavingPageId, {
          silent: true,
          updatePanel: false,
        });
        await flushLocalPersistenceNow();
      } else {
        saveSlideVersion("Page changed", leavingPageId, {
          silent: true,
          updatePanel: false,
        }).catch(() => {});
      }
    }
    clearTempSelection(false);
    selectedObjectIds = [];
    closeObjectEditor();
    currentIndex = index;
    await renderCurrentPage();
    saveClassSession({ silent: true, flushLocal: !isPerfMode() }).catch(
      () => {},
    );
  }

  function currentBlankBackground() {
    const item = currentItem();
    if (item && item.type === "blank")
      return item.bg || lastBoardBackground || "default";
    return lastBoardBackground || "default";
  }

  async function addBlankPage(bg = "default", bgImage = null) {
    const blank = {
      id: createId("blank"),
      type: "blank",
      bg,
    };
    if (bg === "image" && bgImage) blank.bgImage = bgImage;

    if (!pageItems.length) {
      pageItems.push(blank);
      currentIndex = 0;
      sessionId = sessionId || createId("session");
      currentPdfName = currentPdfName || "Blank Board";
    } else {
      pageItems.splice(currentIndex + 1, 0, blank);
      currentIndex += 1;
    }

    emptyBox.classList.add("hidden");
    stage.classList.remove("hidden");

    await renderCurrentPage();
    renderThumbnails();
    await saveClassSession({ silent: true, flushLocal: true });
    if (typeof saveSlideVersion === "function") {
      await saveSlideVersion("New slide added");
      await flushLocalPersistenceNow();
    }
  }

  async function setCurrentBlankBackground(bg) {
    lastBoardBackground = bg;
    const item = currentItem();

    if (!item) {
      await addBlankPage(bg);
      return;
    }

    if (item.type !== "blank") {
      await addBlankPage(bg);
      return;
    }

    item.bg = bg;
    await renderCurrentPage();
    renderThumbnails();
    await saveClassSession({ silent: true, flushLocal: true });
    await saveSlideVersion("Slide background changed");
    await flushLocalPersistenceNow();
  }

  async function addBlankLikeCurrentPage() {
    const item = currentItem();
    if (item?.type === "blank" && item.bg === "image" && item.bgImage) {
      await addBlankPage("image", item.bgImage);
      return;
    }
    await addBlankPage(currentBlankBackground());
  }

  async function duplicateSlideAt(index) {
    if (index < 0 || index >= pageItems.length) return;
    const original = pageItems[index];

    const cloned = JSON.parse(JSON.stringify(original));
    cloned.id = createId(original.type || "blank");

    if (annotations[original.id]) {
      annotations[cloned.id] = JSON.parse(
        JSON.stringify(annotations[original.id]),
      );
    }

    pageItems.splice(index + 1, 0, cloned);
    currentIndex = index + 1;

    emptyBox.classList.add("hidden");
    stage.classList.remove("hidden");

    await renderCurrentPage();
    renderThumbnails();
    await saveClassSession({ silent: true, flushLocal: true });
    if (typeof saveSlideVersion === "function") {
      await saveSlideVersion("Slide duplicated");
      await flushLocalPersistenceNow();
    }
    setStatus("Slide duplicated");
  }

  async function importBackgroundFile(file) {
    if (!file) return;
    const dataUrl = await new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(reader.result);
      reader.onerror = reject;
      reader.readAsDataURL(file);
    });

    let item = currentItem();
    if (!item || item.type !== "blank") {
      await addBlankPage("image");
      item = currentItem();
    }

    item.type = "blank";
    item.bg = "image";
    item.bgImage = dataUrl;
    lastBoardBackground = "image";
    await loadBackgroundImage(dataUrl).catch(() => null);
    await renderCurrentPage();
    renderThumbnails();
    await saveClassSession({ silent: true, flushLocal: true });
    await saveSlideVersion("Background imported");
    await flushLocalPersistenceNow();
    setStatus("Background imported");
  }

  /* ============================================
       POWERPOINT (.pptx) IMPORT — best effort
       Extracts editable text + images per slide and
       places them as board objects. Autoshapes/charts
       are not reproduced (convert to PDF for exact layout).
       ============================================ */
  let jsZipReadyPromise = null;
  function ensureJSZip() {
    if (window.JSZip) return Promise.resolve(window.JSZip);
    if (jsZipReadyPromise) return jsZipReadyPromise;
    jsZipReadyPromise = loadExternalScript(
      "https://unpkg.com/jszip@3.10.1/dist/jszip.min.js",
    )
      .then(() => {
        if (!window.JSZip) throw new Error("JSZip unavailable");
        return window.JSZip;
      })
      .catch((err) => {
        jsZipReadyPromise = null;
        throw err;
      });
    return jsZipReadyPromise;
  }

  const PPTX_REL_NS =
    "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
  const EMU_PER_PX = 9525; // 96 dpi

  // prefix-agnostic child lookup by XML localName
  function xmlChildrenLocal(node, local) {
    const out = [];
    if (!node) return out;
    const all = node.getElementsByTagName("*");
    for (let i = 0; i < all.length; i++) {
      if ((all[i].localName || all[i].nodeName.split(":").pop()) === local)
        out.push(all[i]);
    }
    return out;
  }
  function xmlFirstLocal(node, local) {
    const list = xmlChildrenLocal(node, local);
    return list.length ? list[0] : null;
  }
  function xmlNumAttr(el, name) {
    return el ? Number(el.getAttribute(name)) || 0 : 0;
  }
  // Return {x,y,w,h} in EMU from a shape's xfrm, or null.
  function xfrmRectOf(shapeEl) {
    const xfrm = xmlFirstLocal(shapeEl, "xfrm");
    if (!xfrm) return null;
    const off = xmlFirstLocal(xfrm, "off");
    const ext = xmlFirstLocal(xfrm, "ext");
    if (!off || !ext) return null;
    return {
      x: xmlNumAttr(off, "x"),
      y: xmlNumAttr(off, "y"),
      w: xmlNumAttr(ext, "cx"),
      h: xmlNumAttr(ext, "cy"),
    };
  }
  // Parse a .rels XML into { rId: resolvedTargetPath } relative to a base folder.
  async function parseRels(zip, relsPath, baseFolder) {
    const map = {};
    const entry = zip.file(relsPath);
    if (!entry) return map;
    const xml = new DOMParser().parseFromString(
      await entry.async("string"),
      "application/xml",
    );
    const nodes = xml.getElementsByTagName("*");
    for (let i = 0; i < nodes.length; i++) {
      const n = nodes[i];
      if ((n.localName || "") !== "Relationship") continue;
      const id = n.getAttribute("Id");
      let target = n.getAttribute("Target") || "";
      if (!id || !target) continue;
      if (target.startsWith("../")) {
        target = target.replace(/^(\.\.\/)+/, "");
      } else {
        target = baseFolder + target;
      }
      map[id] = target.replace(/^\//, "");
    }
    return map;
  }
  function mimeFromMediaPath(path) {
    const m = String(path)
      .toLowerCase()
      .match(/\.([a-z0-9]+)$/);
    const ext = m ? m[1] : "";
    return (
      {
        png: "image/png",
        jpg: "image/jpeg",
        jpeg: "image/jpeg",
        gif: "image/gif",
        bmp: "image/bmp",
        webp: "image/webp",
        emf: "image/emf",
        wmf: "image/wmf",
        svg: "image/svg+xml",
      }[ext] || "image/png"
    );
  }

  async function importPptxFile(file) {
    if (!file) return;
    setStatus("Loading PowerPoint…");
    let JSZip;
    try {
      JSZip = await ensureJSZip();
    } catch (e) {
      setStatus("PPTX offline — connect to load importer");
      return;
    }

    let zip;
    try {
      zip = await JSZip.loadAsync(await file.arrayBuffer());
    } catch (e) {
      setStatus("Could not open .pptx file");
      return;
    }

    // Slide size (EMU) from presentation.xml p:sldSz.
    let slideW = 9144000,
      slideH = 6858000; // default 10" x 7.5" @ 914400 EMU/in
    const presEntry = zip.file("ppt/presentation.xml");
    if (presEntry) {
      try {
        const presXml = new DOMParser().parseFromString(
          await presEntry.async("string"),
          "application/xml",
        );
        const sldSz = xmlFirstLocal(presXml, "sldSz");
        if (sldSz) {
          slideW = Number(sldSz.getAttribute("cx")) || slideW;
          slideH = Number(sldSz.getAttribute("cy")) || slideH;
        }
      } catch (e) {}
    }

    // Ordered slide parts.
    const slidePaths = Object.keys(zip.files)
      .filter((p) => /^ppt\/slides\/slide\d+\.xml$/.test(p))
      .sort(
        (a, b) =>
          Number(a.match(/(\d+)\.xml$/)[1]) - Number(b.match(/(\d+)\.xml$/)[1]),
      );
    if (!slidePaths.length) {
      setStatus("No slides found in .pptx");
      return;
    }

    beginPdfLoadingSplash("Importing PowerPoint…");
    try {
      clearPdfRenderMemory();
      clearThumbnailCaches();
      sessionId = createId("session");
      currentPdfName = (file.name || "presentation").replace(/\.pptx$/i, "");
      classNameInput.value = classNameInput.value.trim() || currentPdfName;

      pdfDoc = null;
      pdfBuffer = null;
      pageItems = [];
      annotations = {};
      annotationHistory = {};
      redoHistory = {};
      currentIndex = 0;
      zoom = 1;
      fitMode = "screen";

      for (let s = 0; s < slidePaths.length; s++) {
        const slidePath = slidePaths[s];
        const pageId = sessionId + "_pptx_" + (s + 1);
        pageItems.push({ id: pageId, type: "blank", bg: "default" });
        annotations[pageId] = [];

        let slideXml;
        try {
          slideXml = new DOMParser().parseFromString(
            await zip.file(slidePath).async("string"),
            "application/xml",
          );
        } catch (e) {
          continue;
        }

        const rels = await parseRels(
          zip,
          slidePath.replace(/slides\//, "slides/_rels/") + ".rels",
          "ppt/",
        );

        // Text shapes (p:sp) → board text objects.
        const shapes = xmlChildrenLocal(slideXml, "sp");
        for (const sp of shapes) {
          const txBody = xmlFirstLocal(sp, "txBody");
          if (!txBody) continue;
          const runs = xmlChildrenLocal(txBody, "t")
            .map((t) => t.textContent || "")
            .filter(Boolean);
          const text = runs.join(" ").trim();
          if (!text) continue;
          const rect = xfrmRectOf(sp);
          const nx = rect ? rect.x / slideW : 0.05;
          const ny = rect ? rect.y / slideH : 0.05;
          // approximate font size from first run's sz attribute (centipoints)
          let centiPt = 1800;
          const rPr = xmlFirstLocal(txBody, "rPr");
          if (rPr && rPr.getAttribute("sz"))
            centiPt = Number(rPr.getAttribute("sz")) || centiPt;
          const pt = centiPt / 100;
          const slideWidthPx = slideW / EMU_PER_PX; // EMU → CSS px @ 96 dpi
          const fontPx = (pt * 96) / 72; // points → px @ 96 dpi
          const sizeRatio = slideWidthPx > 0 ? fontPx / slideWidthPx : 0.03;
          annotations[pageId].push({
            id: createId("text"),
            kind: "text",
            text,
            x: Math.max(0, Math.min(0.98, nx)),
            y: Math.max(0, Math.min(0.98, ny)),
            color: "#111827",
            opacity: 1,
            sizeRatio: Math.max(0.008, Math.min(0.09, sizeRatio)),
            bold: false,
            italic: false,
          });
        }

        // Picture shapes (p:pic) → board image objects.
        const pics = xmlChildrenLocal(slideXml, "pic");
        for (const pic of pics) {
          const blip = xmlFirstLocal(pic, "blip");
          if (!blip) continue;
          const embedId =
            blip.getAttributeNS(PPTX_REL_NS, "embed") ||
            blip.getAttribute("r:embed") ||
            "";
          const target = rels[embedId];
          if (!target) continue;
          const mediaEntry = zip.file(target);
          if (!mediaEntry) continue;
          let dataUrl;
          try {
            const b64 = await mediaEntry.async("base64");
            dataUrl = "data:" + mimeFromMediaPath(target) + ";base64," + b64;
          } catch (e) {
            continue;
          }
          const rect = xfrmRectOf(pic);
          const sx = rect ? rect.x / slideW : 0.1;
          const sy = rect ? rect.y / slideH : 0.1;
          const sw = rect ? rect.w / slideW : 0.4;
          const sh = rect ? rect.h / slideH : 0.3;
          annotations[pageId].push({
            id: createId("img"),
            kind: "image",
            src: dataUrl,
            start: { x: Math.max(0, sx), y: Math.max(0, sy) },
            end: { x: Math.min(1, sx + sw), y: Math.min(1, sy + sh) },
            rotation: 0,
            opacity: 1,
            flipX: false,
            flipY: false,
            locked: false,
            strokeColor: "transparent",
            sizeRatio: 0.002,
          });
        }
      }

      emptyBox.classList.add("hidden");
      stage.classList.remove("hidden");
      await renderCurrentPage();
      await renderThumbnails();
      await saveClassSession({ silent: true, flushLocal: true });
      setStatus(
        `Imported ${slidePaths.length} slide${slidePaths.length === 1 ? "" : "s"} (text + images placed; convert to PDF for exact layout)`,
      );
    } catch (err) {
      console.error("PPTX import failed", err);
      setStatus("Failed to import PowerPoint");
    } finally {
      endPdfLoadingSplash();
    }
  }

  async function deleteAllSlides() {
    if (!pageItems.length) return;
    const ok = await appConfirm(
      "Are you sure you want to delete all slides? This action cannot be undone.",
      "INFI-BOARD",
      "Delete All",
      "danger",
    );
    if (!ok) return;

    clearTempSelection(false);
    for (const item of pageItems) {
      delete annotations[item.id];
      delete annotationHistory[item.id];
      delete redoHistory[item.id];
    }
    pageItems.length = 0;
    currentIndex = 0;
    clearThumbnailCaches();
    thumbCount.textContent = "0";
    if (pageBadge) pageBadge.textContent = "0 / 0";
    pageInfo.textContent = "No Page";
    emptyBox.classList.remove("hidden");
    stage.classList.add("hidden");
    setStatus("All slides deleted");
    await saveClassSession({ silent: true, flushLocal: true });
    await flushLocalPersistenceNow();
  }

  async function deleteSlideAt(index) {
    if (index < 0 || index >= pageItems.length) return;
    const ok = await appConfirm(
      "Are you sure you want to delete this slide?",
      "INFI-BOARD",
    );
    if (!ok) return;

    const previousIndex = currentIndex;
    await saveSlideVersion("Before slide deleted", pageItems[index].id, {
      silent: true,
      updatePanel: false,
    });
    const [removed] = pageItems.splice(index, 1);
    if (removed) {
      delete annotations[removed.id];
      delete annotationHistory[removed.id];
      delete redoHistory[removed.id];
    }

    if (!pageItems.length) {
      currentIndex = 0;
      clearThumbnailCaches();
      thumbCount.textContent = "0";
      if (pageBadge) pageBadge.textContent = "0 / 0";
      pageInfo.textContent = "No Page";
      emptyBox.classList.remove("hidden");
      stage.classList.add("hidden");
      setStatus("All slides deleted");
      await saveClassSession({ silent: true, flushLocal: true });
      return;
    }

    if (index === previousIndex)
      currentIndex = Math.min(index, pageItems.length - 1);
    else if (index < previousIndex) currentIndex = previousIndex - 1;
    else currentIndex = previousIndex;

    await renderCurrentPage();
    renderThumbnails();
    await saveClassSession({ silent: true, flushLocal: true });
    await saveSlideVersion("Slide deleted", currentPageId(), { silent: true });
    await flushLocalPersistenceNow();
  }

  async function moveSlide(fromIndex, toIndex) {
    if (
      fromIndex === toIndex ||
      fromIndex < 0 ||
      toIndex < 0 ||
      fromIndex >= pageItems.length ||
      toIndex >= pageItems.length
    )
      return;
    const [moved] = pageItems.splice(fromIndex, 1);
    pageItems.splice(toIndex, 0, moved);

    if (currentIndex === fromIndex) currentIndex = toIndex;
    else if (fromIndex < currentIndex && toIndex >= currentIndex)
      currentIndex -= 1;
    else if (fromIndex > currentIndex && toIndex <= currentIndex)
      currentIndex += 1;

    await renderCurrentPage();
    renderThumbnails();
    await saveClassSession({
      silent: true,
      skipInfiCloudSave: true,
      flushLocal: true,
    });
    autoSaveLight("Page reordered");
    setStatus("Slide moved");
  }

  async function legacyExportAnnotatedPDF() {
    if (!pageItems.length) return;

    setStatus("Exporting annotated PDF...");

    let outputPdf = null;

    for (let i = 0; i < pageItems.length; i++) {
      const item = pageItems[i];
      const canvas = document.createElement("canvas");
      const ctx = canvas.getContext("2d");

      let w = 1280;
      let h = 720;

      if (item.type === "pdf" && pdfDoc) {
        const page = await pdfDoc.getPage(item.pdfPage);
        const viewport = page.getViewport({ scale: 2 });
        w = viewport.width;
        h = viewport.height;
        canvas.width = w;
        canvas.height = h;

        await page.render({ canvasContext: ctx, viewport }).promise;
        ctx.setTransform(1, 0, 0, 1, 0, 0);
      } else {
        canvas.width = w;
        canvas.height = h;
        await drawBlankBackgroundOnCanvasAsync(ctx, item, w, h);
      }

      drawStrokesForExport(ctx, annotations[item.id] || [], w, h);

      const imageData = canvas.toDataURL("image/jpeg", 0.92);
      const orientation = w > h ? "landscape" : "portrait";

      if (!outputPdf) {
        outputPdf = new jsPDF({ orientation, unit: "pt", format: [w, h] });
      } else {
        outputPdf.addPage([w, h], orientation);
      }

      outputPdf.addImage(imageData, "JPEG", 0, 0, w, h);
    }

    const now = new Date();
    const fileName =
      "INFI-BOARD_" +
      safeClassName().replace(/[^\w\-]+/g, "_") +
      "_" +
      now.getFullYear() +
      "-" +
      String(now.getMonth() + 1).padStart(2, "0") +
      "-" +
      String(now.getDate()).padStart(2, "0") +
      ".pdf";

    outputPdf.save(fileName);
    setStatus("Export completed");
  }

  async function drawBlankBackgroundOnCanvasAsync(ctx, item, w, h) {
    const bg = item.bg || "default";
    if (bg === "image" && item.bgImage) {
      ctx.fillStyle = "#ffffff";
      ctx.fillRect(0, 0, w, h);
      try {
        const img = await loadBackgroundImage(item.bgImage);
        ctx.fillStyle = "#ffffff";
        ctx.fillRect(0, 0, w, h);
        drawImageCover(ctx, img, w, h);
      } catch {
        drawBlankBackgroundOnCanvas(ctx, "white", w, h);
      }
    } else if (bg === "default") {
      ctx.fillStyle = "#1a0000";
      ctx.fillRect(0, 0, w, h);
      try {
        const img = await loadBackgroundImage(DEFAULT_SLIDE_BG_SRC);
        drawImageContain(ctx, img, w, h);
      } catch {
        // Keep the dark board fill already drawn above instead of forcing
        // a white background that doesn't match the actual board color.
      }
    } else {
      drawBlankBackgroundOnCanvas(ctx, bg, w, h);
    }
  }

  function drawBlankBackgroundOnCanvas(ctx, bg, w, h) {
    if (bg === "green") {
      ctx.fillStyle = "#154734";
      ctx.fillRect(0, 0, w, h);
    } else if (bg === "black") {
      ctx.fillStyle = "#111114";
      ctx.fillRect(0, 0, w, h);
    } else if (bg === "grid") {
      ctx.fillStyle = "#ffffff";
      ctx.fillRect(0, 0, w, h);
      ctx.strokeStyle = "rgba(100, 116, 139, 0.3)";
      ctx.lineWidth = 1;
      const step = Math.max(8, Math.round(w / 24));
      for (let x = 0; x < w; x += step) {
        ctx.beginPath();
        ctx.moveTo(x, 0);
        ctx.lineTo(x, h);
        ctx.stroke();
      }
      for (let y = 0; y < h; y += step) {
        ctx.beginPath();
        ctx.moveTo(0, y);
        ctx.lineTo(w, y);
        ctx.stroke();
      }
    } else if (bg === "dots") {
      ctx.fillStyle = "#ffffff";
      ctx.fillRect(0, 0, w, h);
      ctx.fillStyle = "rgba(71, 85, 105, 0.4)";
      const gap = Math.max(8, Math.round(w / 26));
      for (let x = gap / 2; x < w; x += gap) {
        for (let y = gap / 2; y < h; y += gap) {
          ctx.beginPath();
          ctx.arc(x, y, Math.max(1, gap / 18), 0, Math.PI * 2);
          ctx.fill();
        }
      }
    } else if (bg.startsWith("color:")) {
      ctx.fillStyle = bg.slice(6) || "#ffffff";
      ctx.fillRect(0, 0, w, h);
    } else if (bg === "ruled") {
      ctx.fillStyle = "#fffdf4";
      ctx.fillRect(0, 0, w, h);
      ctx.strokeStyle = "rgba(59, 130, 246, 0.24)";
      ctx.lineWidth = 1;
      for (let y = 55; y < h; y += 42) {
        ctx.beginPath();
        ctx.moveTo(0, y);
        ctx.lineTo(w, y);
        ctx.stroke();
      }
      ctx.strokeStyle = "rgba(239, 68, 68, 0.25)";
      ctx.beginPath();
      ctx.moveTo(90, 0);
      ctx.lineTo(90, h);
      ctx.stroke();
    } else {
      ctx.fillStyle = "#ffffff";
      ctx.fillRect(0, 0, w, h);
    }
  }

  function drawStrokesForExport(ctx, strokes, w, h) {
    for (const stroke of strokes) drawStroke(ctx, stroke, w, h);
  }

  // Thumbnail cache: keyed by page/version/render mode. Cards stay stable;
  // canvases render lazily when visible or active.
  const _thumbCache = new Map();
  const _thumbCardById = new Map();
  const _thumbVersions = new Map();
  const _thumbRendering = new Map();
  const _thumbRenderTasks = new Map();
  // _thumbObserver reuse
  let _thumbVisibleTimer = null;

  function _thumbCacheKey(item) {
    const pageId = item.id || "";
    const version = _thumbVersions.get(pageId) || 0;
    return [
      pageId,
      version,
      item.type,
      item.pdfPage || "",
      item.bg || "",
      item.bgImage ? item.bgImage.length : 0,
      isPerfMode() ? "perf" : "full",
    ].join("|");
  }

  function _thumbCacheLimit() {
    return isPerfMode() ? 36 : 80;
  }

  function _touchThumbCache(key) {
    const cached = _thumbCache.get(key);
    if (!cached) return null;
    _thumbCache.delete(key);
    cached.lastUsed = Date.now();
    _thumbCache.set(key, cached);
    return cached;
  }

  function _drawCachedThumb(canvas, cached) {
    canvas.width = cached.width;
    canvas.height = cached.height;
    canvas.getContext("2d").drawImage(cached.canvas, 0, 0);
  }

  function _storeThumbCache(key, sourceCanvas) {
    if (!sourceCanvas || !sourceCanvas.width || !sourceCanvas.height) return;
    const canvas = document.createElement("canvas");
    canvas.width = sourceCanvas.width;
    canvas.height = sourceCanvas.height;
    canvas.getContext("2d").drawImage(sourceCanvas, 0, 0);
    if (_thumbCache.has(key)) {
      const previous = _thumbCache.get(key);
      _releaseCanvasMemory(previous?.canvas);
      _thumbCache.delete(key);
    }
    _thumbCache.set(key, {
      canvas,
      width: canvas.width,
      height: canvas.height,
      lastUsed: Date.now(),
    });
    while (_thumbCache.size > _thumbCacheLimit()) {
      const oldestKey = _thumbCache.keys().next().value;
      const oldest = _thumbCache.get(oldestKey);
      _releaseCanvasMemory(oldest?.canvas);
      _thumbCache.delete(oldestKey);
    }
  }

  function _deleteThumbCacheForPage(pageId) {
    for (const [key, cached] of _thumbCache.entries()) {
      if (key.startsWith(pageId + "|")) {
        _releaseCanvasMemory(cached?.canvas);
        _thumbCache.delete(key);
      }
    }
  }

  function clearThumbnailCaches(options = {}) {
    for (const active of _thumbRenderTasks.values()) {
      try {
        active?.task?.cancel?.();
      } catch {}
    }
    _thumbRenderTasks.clear();
    clearTimeout(_thumbVisibleTimer);
    _thumbVisibleTimer = null;
    clearTimeout(window.thumbTimer);
    for (const cached of _thumbCache.values())
      _releaseCanvasMemory(cached?.canvas);
    _thumbCache.clear();
    _thumbVersions.clear();
    _thumbRendering.clear();
    if (!options.keepDom) {
      if (_thumbObserver) _thumbObserver.disconnect();
      _thumbObserver = null;
      _thumbCardById.clear();
      if (thumbList) thumbList.innerHTML = "";
    }
  }

  function markThumbnailDirty(pageId = currentPageId()) {
    if (!pageId) return;
    _thumbVersions.set(pageId, (_thumbVersions.get(pageId) || 0) + 1);
    _deleteThumbCacheForPage(pageId);
    const card = _thumbCardById.get(pageId);
    if (card) card.dataset.renderedKey = "";
  }

  function markAllThumbnailsDirty() {
    for (const item of pageItems) markThumbnailDirty(item.id);
    for (const card of _thumbCardById.values()) card.dataset.renderedKey = "";
  }

  function isThumbnailPanelVisible() {
    return (
      thumbnailSection &&
      thumbList &&
      !thumbnailSection.classList.contains("hidden") &&
      !thumbList.classList.contains("hidden") &&
      thumbnailSection.offsetParent !== null
    );
  }

  function ensureThumbObserver() {
    if (_thumbObserver || !("IntersectionObserver" in window))
      return _thumbObserver;
    _thumbObserver = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          if (entry.isIntersecting) {
            if (window.requestIdleCallback) {
              window.requestIdleCallback(() =>
                renderThumbnailCard(entry.target),
              );
            } else {
              setTimeout(() => renderThumbnailCard(entry.target), 50);
            }
          }
        }
      },
      { root: thumbnailSection, rootMargin: "160px 0px", threshold: 0.01 },
    );
    return _thumbObserver;
  }

  function createThumbnailCard(item, index) {
    const card = document.createElement("div");
    const actions = document.createElement("div");
    actions.className = "thumb-actions pw-thumb-overlay";

    const moveUpBtn = document.createElement("button");
    moveUpBtn.type = "button";
    moveUpBtn.title = "Move Slide Up";
    moveUpBtn.setAttribute("aria-label", "Move Slide Up");
    moveUpBtn.innerHTML = '<i data-lucide="arrow-up"></i>';
    moveUpBtn.onclick = (event) => {
      event.stopPropagation();
      const index = Number(card.dataset.index);
      if (index > 0) void moveSlide(index, index - 1);
    };
    actions.appendChild(moveUpBtn);

    const moveDownBtn = document.createElement("button");
    moveDownBtn.type = "button";
    moveDownBtn.title = "Move Slide Down";
    moveDownBtn.setAttribute("aria-label", "Move Slide Down");
    moveDownBtn.innerHTML = '<i data-lucide="arrow-down"></i>';
    moveDownBtn.onclick = (event) => {
      event.stopPropagation();
      const index = Number(card.dataset.index);
      if (index < pageItems.length - 1) void moveSlide(index, index + 1);
    };
    actions.appendChild(moveDownBtn);

    const duplicateBtn = document.createElement("button");
    duplicateBtn.type = "button";
    duplicateBtn.className = "pw-thumb-action";
    duplicateBtn.title = "Duplicate slide";
    duplicateBtn.setAttribute("aria-label", "Duplicate slide");
    duplicateBtn.innerHTML = '<i data-lucide="copy"></i>';
    duplicateBtn.onclick = (event) => {
      event.stopPropagation();
      void duplicateSlideAt(Number(card.dataset.index));
    };
    actions.appendChild(duplicateBtn);

    const addBtn = document.createElement("button");
    addBtn.type = "button";
    addBtn.className = "pw-thumb-add";
    addBtn.title = "Add slide after current";
    addBtn.setAttribute("aria-label", "Add slide after current");
    addBtn.innerHTML = '<i data-lucide="copy-plus"></i>';
    addBtn.onclick = (event) => {
      event.stopPropagation();
      void addBlankLikeCurrentPage();
    };
    actions.appendChild(addBtn);

    const deleteBtn = document.createElement("button");
    deleteBtn.type = "button";
    deleteBtn.className = "pw-thumb-delete";
    deleteBtn.title = "Delete slide";
    deleteBtn.setAttribute("aria-label", "Delete slide");
    deleteBtn.innerHTML = '<i data-lucide="trash-2"></i>';
    deleteBtn.onclick = (event) => {
      event.stopPropagation();
      deleteSlideAt(Number(card.dataset.index));
    };
    actions.appendChild(deleteBtn);

    const favoriteBtn = document.createElement("button");
    favoriteBtn.type = "button";
    favoriteBtn.className = "pw-thumb-favorite";
    favoriteBtn.title = "Favorite slide";
    favoriteBtn.setAttribute("aria-label", "Favorite slide");
    favoriteBtn.setAttribute("aria-pressed", "false");
    favoriteBtn.innerHTML = '<i data-lucide="star"></i>';
    favoriteBtn.onclick = (event) => {
      event.stopPropagation();
      const page = pageItems[Number(card.dataset.index)];
      if (!page) return;
      page.favorite = !page.favorite;
      updateThumbnailCard(card, page, Number(card.dataset.index));
      void saveClassSession({
        silent: true,
        skipInfiCloudSave: true,
        localOnly: true,
      });
      refreshIcons();
    };
    actions.appendChild(favoriteBtn);

    const preview = document.createElement("div");
    preview.className = "pw-thumb-preview";
    const canvas = document.createElement("canvas");
    preview.appendChild(canvas);

    const number = document.createElement("div");
    number.className = "pw-thumb-number";

    const lock = document.createElement("div");
    lock.className = "pw-thumb-lock";
    lock.title = "Slide protected";
    lock.setAttribute("aria-hidden", "true");
    lock.innerHTML = '<i data-lucide="shield"></i>';

    const label = document.createElement("div");
    label.className = "thumb-label";

    card.appendChild(preview);
    card.appendChild(number);
    card.appendChild(lock);
    card.appendChild(actions);
    card.appendChild(label);
    attachThumbnailPointerHandlers(card);
    updateThumbnailCard(card, item, index);
    return card;
  }

  function updateThumbnailCard(card, item, index) {
    const previousPageId = card.dataset.pageId || "";
    const isDragging = card.classList.contains("dragging");
    card.className = [
      "thumb-card",
      "pw-thumb-card",
      index === currentIndex ? "active" : "",
      isDragging ? "dragging" : "",
      item.favorite ? "is-favorite" : "",
    ]
      .filter(Boolean)
      .join(" ");
    card.dataset.index = String(index);
    card.dataset.pageId = item.id || "";
    card.setAttribute("role", "button");
    card.setAttribute("aria-label", "Open slide " + (index + 1));
    card.setAttribute(
      "aria-current",
      index === currentIndex ? "page" : "false",
    );
    card.querySelector(".thumb-label").textContent =
      item.type === "pdf" ? "PDF Page " + item.pdfPage : "Blank Board";
    card.querySelector(".pw-thumb-number").textContent = String(index + 1);
    const favoriteBtn = card.querySelector(".pw-thumb-favorite");
    if (favoriteBtn)
      favoriteBtn.setAttribute(
        "aria-pressed",
        item.favorite ? "true" : "false",
      );
    if (previousPageId && previousPageId !== item.id)
      card.dataset.renderedKey = "";
  }

  function renderThumbnails(isContinuation = false) {
    // If a render is already in progress, reject its promise and start fresh,
    // but only if this is a brand new render attempt
    if (
      !isContinuation &&
      window._renderThumbnailsPromise !== undefined &&
      window._renderThumbnailsReject !== undefined
    ) {
      window._renderThumbnailsReject(new Error("Superseded by new render"));
      window._renderThumbnailsPromise = undefined;
      window._renderThumbnailsResolve = undefined;
      window._renderThumbnailsReject = undefined;
    }

    // If this is a new render, reset state
    if (!isContinuation) {
      // Cancel any pending animation frame from a previous render
      if (window._renderThumbnailsRafId !== undefined) {
        cancelAnimationFrame(window._renderThumbnailsRafId);
        delete window._renderThumbnailsRafId;
      }

      thumbnailRenderToken++;
      thumbCount.textContent = String(pageItems.length);
      const observer = ensureThumbObserver();
      const liveIds = new Set();

      // Reset state for a new render. Disconnect first: an
      // IntersectionObserver keeps its targets alive, so dropping the cards
      // below without unobserving leaked a whole detached card set (with
      // their canvases) on every rebuild.
      if (observer) observer.disconnect();
      _thumbCardById.clear();
      _thumbVersions.clear();
      _thumbRendering.clear();
      thumbList.textContent = "";
      window._renderThumbnailsChunkIndex = 0;
      window._renderThumbnailsObserver = observer;
      window._renderThumbnailsLiveIds = liveIds;

      // Create promise for this render
      window._renderThumbnailsPromise = new Promise((resolve, reject) => {
        window._renderThumbnailsResolve = resolve;
        window._renderThumbnailsReject = reject;
      }).catch(() => {});
    }

    // Process items in chunks to avoid blocking the main thread
    const chunkSize = 20;
    const startIndex = window._renderThumbnailsChunkIndex;
    const endIndex = Math.min(startIndex + chunkSize, pageItems.length);
    const observer = window._renderThumbnailsObserver;
    const liveIds = window._renderThumbnailsLiveIds;

    const fragment = document.createDocumentFragment();

    for (let i = startIndex; i < endIndex; i++) {
      const item = pageItems[i];
      liveIds.add(item.id);
      let card = _thumbCardById.get(item.id);
      if (!card) {
        card = createThumbnailCard(item, i);
        _thumbCardById.set(item.id, card);
      } else {
        updateThumbnailCard(card, item, i);
      }
      fragment.appendChild(card);
      if (observer) observer.observe(card);
    }

    thumbList.appendChild(fragment);
    window._renderThumbnailsChunkIndex = endIndex;

    // Clean up removed items (only on final chunk)
    if (endIndex >= pageItems.length) {
      for (const [pageId, card] of _thumbCardById.entries()) {
        if (!liveIds.has(pageId)) {
          if (observer) observer.unobserve(card);
          _deleteThumbCacheForPage(pageId);
          _thumbCardById.delete(pageId);
          _thumbVersions.delete(pageId);
          _thumbRendering.delete(pageId);
        }
      }
    }

    // If we have more items to process, schedule next chunk
    if (endIndex < pageItems.length) {
      window._renderThumbnailsRafId = requestAnimationFrame(() =>
        renderThumbnails(true),
      );
    } else {
      // Finished rendering all thumbnails
      delete window._renderThumbnailsChunkIndex;
      delete window._renderThumbnailsObserver;
      delete window._renderThumbnailsLiveIds;
      delete window._renderThumbnailsRafId;
      refreshIcons();
      scheduleVisibleThumbnailRender(40);
      renderActiveThumbnail();

      // Resolve the promise when all chunks are done
      if (window._renderThumbnailsResolve) {
        window._renderThumbnailsResolve();
        window._renderThumbnailsPromise = undefined;
        window._renderThumbnailsResolve = undefined;
        window._renderThumbnailsReject = undefined;
      }
    }

    // Return the promise so callers can await completion
    return window._renderThumbnailsPromise;
  }

  function attachThumbnailPointerHandlers(card) {
    observeThumbnailCard(card);

    let holdTimer = null;
    let dragging = false;
    let startX = 0;
    let startY = 0;

    card.addEventListener("pointerdown", (event) => {
      if (event.target.closest("button")) return;
      startX = event.clientX;
      startY = event.clientY;
      dragging = false;
      holdTimer = setTimeout(() => {
        dragging = true;
        card.classList.add("dragging");
        card.setPointerCapture?.(event.pointerId);
        setStatus("Slide drag ready");
      }, 320);
    });

    card.addEventListener("pointermove", (event) => {
      if (!holdTimer) return;
      const moved = Math.hypot(event.clientX - startX, event.clientY - startY);
      if (!dragging && moved > 18) {
        clearTimeout(holdTimer);
        holdTimer = null;
      }
    });

    card.addEventListener("pointerup", async (event) => {
      clearTimeout(holdTimer);
      holdTimer = null;

      if (dragging) {
        const target = document
          .elementFromPoint(event.clientX, event.clientY)
          ?.closest(".thumb-card");
        const targetIndex = Number(target?.dataset.index);
        card.classList.remove("dragging");
        lastThumbDragTime = Date.now();
        const sourceIndex = Number(card.dataset.index);
        if (Number.isInteger(sourceIndex) && Number.isInteger(targetIndex))
          await moveSlide(sourceIndex, targetIndex);
        return;
      }

      const index = Number(card.dataset.index);
      if (Number.isInteger(index) && Date.now() - lastThumbDragTime > 450)
        goToPage(index);
    });

    card.addEventListener("pointercancel", () => {
      clearTimeout(holdTimer);
      holdTimer = null;
      dragging = false;
      card.classList.remove("dragging");
    });
  }

  function isThumbCardVisible(card) {
    if (!isThumbnailPanelVisible()) return false;
    const rootRect = thumbnailSection.getBoundingClientRect();
    const rect = card.getBoundingClientRect();
    return (
      rect.bottom >= rootRect.top - 160 && rect.top <= rootRect.bottom + 160
    );
  }

  async function renderThumbnailCard(card, force = false) {
    const pageId = card?.dataset?.pageId || "";
    const index = Number(card?.dataset?.index);
    const item = pageItems[index];
    if (!item || item.id !== pageId) return;

    const cacheKey = _thumbCacheKey(item);
    if (!force && card.dataset.renderedKey === cacheKey) return;

    const canvas = card.querySelector("canvas");
    const cached = _touchThumbCache(cacheKey);
    if (cached) {
      _drawCachedThumb(canvas, cached);
      card.dataset.renderedKey = cacheKey;
      return;
    }

    if (_thumbRendering.get(pageId) === cacheKey) return;
    _thumbRendering.set(pageId, cacheKey);
    const token = thumbnailRenderToken;

    try {
      const rendered = await renderSingleThumbnail(
        canvas,
        item,
        cacheKey,
        token,
      );
      if (rendered === false) return;
      if (
        token !== thumbnailRenderToken ||
        card.dataset.pageId !== pageId ||
        _thumbCacheKey(item) !== cacheKey
      )
        return;
      _storeThumbCache(cacheKey, canvas);
      card.dataset.renderedKey = cacheKey;
    } finally {
      if (_thumbRendering.get(pageId) === cacheKey)
        _thumbRendering.delete(pageId);
    }
  }

  function renderActiveThumbnail() {
    const item = currentItem();
    if (!item) return;
    const card = _thumbCardById.get(item.id);
    if (card) renderThumbnailCard(card);
  }

  function renderVisibleThumbnails(force = false) {
    if (!isThumbnailPanelVisible()) return;
    let rendered = 0;
    const maxPerPass = isPerfMode() ? 3 : 5; // Perf: fewer thumbnails per RAF tick
    for (const card of _thumbCardById.values()) {
      if (!card.classList.contains("active") && !isThumbCardVisible(card))
        continue;
      renderThumbnailCard(card, force);
      rendered++;
      if (rendered >= maxPerPass) break;
    }
  }

  // Phase 4: IntersectionObserver Thumbnail Virtualization & Bitmap Cleanup
  let _thumbObserver = null;

  function initThumbnailObserver() {
    if (typeof IntersectionObserver === "undefined") return;
    if (_thumbObserver) _thumbObserver.disconnect();

    _thumbObserver = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          const card = entry.target;
          if (entry.isIntersecting) {
            renderThumbnailCard(card);
          }
          // Intentionally NOT releasing canvas memory when out of view —
          // keep rendered thumbnails cached once drawn to avoid unnecessary re-renders.
        }
      },
      {
        root: document.getElementById("thumbnailSection") || null,
        rootMargin: "150px 0px 150px 0px",
        threshold: 0.01,
      },
    );
  }

  function observeThumbnailCard(card) {
    if (_thumbObserver && card) {
      _thumbObserver.observe(card);
    }
  }

  function scheduleVisibleThumbnailRender(delay = 80, force = false) {
    clearTimeout(_thumbVisibleTimer);
    _thumbVisibleTimer = setTimeout(() => {
      _thumbVisibleTimer = null;
      renderVisibleThumbnails(force);
    }, delay);
  }

  async function renderSingleThumbnail(
    canvas,
    item,
    cacheKey = "",
    token = thumbnailRenderToken,
  ) {
    const ctx = canvas.getContext("2d");
    // Use smaller thumbnail in perf mode to reduce render work
    const maxW = isPerfMode() ? 72 : 100; // Perf: smaller thumbnails render faster

    if (item.type === "pdf" && pdfDoc) {
      try {
        const page = await pdfDoc.getPage(item.pdfPage);
        if (
          token !== thumbnailRenderToken ||
          _thumbRendering.get(item.id) !== cacheKey
        )
          return false;
        const viewport = page.getViewport({ scale: 1 });
        const scale = maxW / viewport.width;
        const thumbViewport = page.getViewport({ scale });

        canvas.width = Math.floor(thumbViewport.width);
        canvas.height = Math.floor(thumbViewport.height);

        const previousTask = _thumbRenderTasks.get(item.id);
        if (previousTask?.task && previousTask.cacheKey !== cacheKey) {
          try {
            previousTask.task.cancel();
          } catch {}
        }

        const renderTask = page.render({
          canvasContext: ctx,
          viewport: thumbViewport,
        });
        _thumbRenderTasks.set(item.id, { task: renderTask, cacheKey, token });
        try {
          await renderTask.promise;
        } catch (error) {
          if (error && error.name === "RenderingCancelledException")
            return false;
          throw error;
        } finally {
          const activeTask = _thumbRenderTasks.get(item.id);
          if (activeTask?.task === renderTask)
            _thumbRenderTasks.delete(item.id);
        }
        if (
          token !== thumbnailRenderToken ||
          _thumbRendering.get(item.id) !== cacheKey
        )
          return false;
        drawStrokesForExport(
          ctx,
          annotations[item.id] || [],
          canvas.width,
          canvas.height,
        );
      } catch (error) {
        console.warn("Thumbnail render failed for page", item.pdfPage, error);
        drawThumbFallback(ctx, canvas, "PDF");
        // Not a real render: returning true here cached the "PDF"
        // placeholder under the page's own key, so the page kept the
        // placeholder (and lost its ink) for the rest of the session.
        return false;
      }
    } else {
      canvas.width = maxW;
      canvas.height = isPerfMode() ? 40 : 56; // Perf: smaller height
      await drawBlankBackgroundOnCanvasAsync(
        ctx,
        item,
        canvas.width,
        canvas.height,
      );
      if (
        token !== thumbnailRenderToken ||
        _thumbRendering.get(item.id) !== cacheKey
      )
        return false;
      drawStrokesForExport(
        ctx,
        annotations[item.id] || [],
        canvas.width,
        canvas.height,
      );
    }
    return true;
  }

  function drawThumbFallback(ctx, canvas, text) {
    canvas.width = 118;
    canvas.height = 66;
    ctx.fillStyle = "#ffffff";
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.fillStyle = "#111827";
    ctx.font = "bold 18px Arial";
    ctx.fillText(text, 42, 38);
  }

  function highlightActiveThumb() {
    const cards = thumbList.querySelectorAll(".thumb-card");
    cards.forEach((card, idx) => {
      const active = idx === currentIndex;
      card.classList.toggle("active", active);
      card.setAttribute("aria-current", active ? "page" : "false");
    });
    renderActiveThumbnail();
  }

  function renderThumbnailsSoon(pageId = currentPageId()) {
    markThumbnailDirty(pageId);
    clearTimeout(window.thumbTimer);
    const delay = isPerfMode() ? 600 : 400;
    window.thumbTimer = setTimeout(() => {
      const card = _thumbCardById.get(pageId);
      if (card && isThumbnailPanelVisible()) renderThumbnailCard(card, true);
    }, delay);
  }

  let _bringForwardZ = 60;
  function bringForward(element) {
    // Perf: avoid querySelectorAll on every call - use incrementing z-index
    _bringForwardZ = Math.max(_bringForwardZ, 60) + 1;
    element.style.zIndex = String(_bringForwardZ);
  }

  function closeToolWidgets(exceptId = "") {
    document.querySelectorAll(".floating-widget").forEach((widget) => {
      if (widget.id === "widget-" + exceptId) return;
      if (widget._cleanup) widget._cleanup();
      widget.remove();
    });
  }

  function makeDraggable(element, handle = element, onMove = null) {
    let dragging = false;
    let offsetX = 0;
    let offsetY = 0;

    handle.addEventListener("pointerdown", (event) => {
      if (event.button !== undefined && event.button !== 0) return;
      if (
        event.target.closest(
          "button, input, textarea, select, label, a, [data-no-drag]",
        )
      )
        return;
      dragging = true;
      bringForward(element);
      const style = window.getComputedStyle(element);
      if (style.position !== "fixed" && style.position !== "absolute") {
        element.style.position = "fixed";
        element.style.margin = "0";
      }
      const rect = element.getBoundingClientRect();
      element.style.left = rect.left + "px";
      element.style.top = rect.top + "px";
      element.style.right = "auto";
      element.style.bottom = "auto";
      offsetX = event.clientX - rect.left;
      offsetY = event.clientY - rect.top;
      handle.setPointerCapture?.(event.pointerId);
      event.preventDefault();
    });

    handle.addEventListener("pointermove", (event) => {
      if (!dragging) return;
      const maxX = window.innerWidth - element.offsetWidth - 8;
      const maxY = window.innerHeight - element.offsetHeight - 8;
      const left = Math.max(8, Math.min(maxX, event.clientX - offsetX));
      const top = Math.max(8, Math.min(maxY, event.clientY - offsetY));
      element.style.left = left + "px";
      element.style.top = top + "px";
      if (onMove) onMove(element);
    });

    const stop = (event) => {
      dragging = false;
      handle.releasePointerCapture?.(event.pointerId);
    };
    handle.addEventListener("pointerup", stop);
    handle.addEventListener("pointercancel", stop);
  }

  function openWidget(id, title, bodyHtml, onMount = null) {
    const existing = document.getElementById("widget-" + id);
    if (existing) {
      closeToolWidgets(id);
      bringForward(existing);
      return existing;
    }

    closeToolWidgets();
    const widget = document.createElement("section");
    widget.className = "floating-widget";
    widget.id = "widget-" + id;
    widget.style.left = 24 + (widgetOffset % 7) * 24 + "px";
    widget.style.top = 96 + (widgetOffset % 7) * 22 + "px";
    widgetOffset++;
    widget.innerHTML = `
        <div class="widget-head">
          <strong>${title}</strong>
          <button class="widget-close" aria-label="Close ${title}"><i data-lucide="x"></i></button>
        </div>
        <div class="widget-body">${bodyHtml}</div>
      `;
    widgetLayer.appendChild(widget);
    makeDraggable(widget, widget.querySelector(".widget-head"));
    widget.querySelector(".widget-close").onclick = () => {
      if (widget._cleanup) widget._cleanup();
      widget.remove();
    };
    if (onMount) onMount(widget);
    refreshIcons();
    return widget;
  }

  function drawProtractorCanvas(canvas) {
    const ctx = canvas.getContext("2d");
    const w = canvas.width;
    const h = canvas.height;
    ctx.clearRect(0, 0, w, h);
    ctx.strokeStyle = "rgba(3, 30, 52, 0.95)";
    ctx.fillStyle = "rgba(186, 235, 255, 0.48)";
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.arc(w / 2, h - 10, w * 0.44, Math.PI, 0);
    ctx.lineTo(w / 2, h - 10);
    ctx.closePath();
    ctx.fill();
    ctx.stroke();
    for (let deg = 0; deg <= 180; deg += 5) {
      const angle = Math.PI - (deg * Math.PI) / 180;
      const inner = deg % 10 === 0 ? w * 0.37 : w * 0.4;
      const outer = w * 0.44;
      const cx = w / 2;
      const cy = h - 10;
      ctx.beginPath();
      ctx.moveTo(cx + Math.cos(angle) * inner, cy - Math.sin(angle) * inner);
      ctx.lineTo(cx + Math.cos(angle) * outer, cy - Math.sin(angle) * outer);
      ctx.stroke();
      if (deg % 30 === 0) {
        ctx.font = "700 12px Plus Jakarta Sans, Arial";
        ctx.fillStyle = "#031e34";
        ctx.fillText(
          String(deg),
          cx + Math.cos(angle) * (inner - 20) - 8,
          cy - Math.sin(angle) * (inner - 20),
        );
      }
    }
  }

  function drawSetSquareCanvas(canvas, type) {
    const ctx = canvas.getContext("2d");
    const w = canvas.width;
    const h = canvas.height;
    ctx.clearRect(0, 0, w, h);
    ctx.fillStyle = "rgba(186, 235, 255, 0.42)";
    ctx.strokeStyle = "rgba(3, 30, 52, 0.95)";
    ctx.lineWidth = 3;
    const pts =
      type === "45"
        ? [
            { x: 20, y: h - 20 },
            { x: w - 20, y: h - 20 },
            { x: 20, y: 20 },
          ]
        : [
            { x: 20, y: h - 20 },
            { x: w - 20, y: h - 20 },
            { x: 90, y: 20 },
          ];
    ctx.beginPath();
    ctx.moveTo(pts[0].x, pts[0].y);
    ctx.lineTo(pts[1].x, pts[1].y);
    ctx.lineTo(pts[2].x, pts[2].y);
    ctx.closePath();
    ctx.fill();
    ctx.stroke();
    ctx.strokeRect(38, h - 58, 38, 38);
  }

  function createGuide(className, html = "") {
    const guide = document.createElement("div");
    guide.className = "guide-overlay " + className;
    guide.innerHTML = html;
    widgetLayer.appendChild(guide);
    makeDraggable(guide, guide);
    bringForward(guide);
    return guide;
  }

  function openCalculator() {
    const keys = [
      "7",
      "8",
      "9",
      "/",
      "4",
      "5",
      "6",
      "*",
      "1",
      "2",
      "3",
      "-",
      "0",
      ".",
      "=",
      "+",
      "sin(",
      "cos(",
      "tan(",
      "log(",
      "ln(",
      "sqrt(",
      "^",
      "(",
      ")",
      "pi",
      "C",
    ];
    openWidget(
      "calculator",
      "Scientific Calculator",
      `
        <input class="calc-display" value="" readonly />
        <div class="calc-grid">${keys.map((k) => `<button data-calc="${k}">${k}</button>`).join("")}</div>
      `,
      (widget) => {
        const display = widget.querySelector(".calc-display");
        widget.querySelectorAll("[data-calc]").forEach((btn) => {
          btn.onclick = () => {
            const key = btn.dataset.calc;
            if (key === "C") display.value = "";
            else if (key === "=") {
              try {
                const expr = display.value
                  .replace(/\bpi\b/g, "Math.PI")
                  .replace(/sin\(/g, "Math.sin(")
                  .replace(/cos\(/g, "Math.cos(")
                  .replace(/tan\(/g, "Math.tan(")
                  .replace(/log\(/g, "Math.log10(")
                  .replace(/ln\(/g, "Math.log(")
                  .replace(/sqrt\(/g, "Math.sqrt(")
                  .replace(/\^/g, "**");
                if (!/^[0-9+\-*/().,\sMathPIcosintalqrgf*]+$/.test(expr))
                  throw new Error("bad expression");
                display.value = String(Function("return " + expr)());
              } catch {
                display.value = "Error";
              }
            } else display.value += key;
          };
        });
      },
    );
  }

  function openProtractor() {
    let guide = null;
    openWidget(
      "protractor",
      "Protractor",
      `
        <label>Rotation<input id="protRotate" type="range" min="-180" max="180" value="0"></label>
        <label>Opacity<input id="protOpacity" type="range" min="25" max="100" value="82"></label>
      `,
      (widget) => {
        guide = createGuide(
          "protractor-overlay",
          '<canvas width="360" height="190"></canvas>',
        );
        drawProtractorCanvas(guide.querySelector("canvas"));
        widget.querySelector("#protRotate").oninput = (e) =>
          (guide.style.transform = `rotate(${e.target.value}deg)`);
        widget.querySelector("#protOpacity").oninput = (e) =>
          (guide.style.opacity = String(Number(e.target.value) / 100));
        widget._cleanup = () => guide?.remove();
      },
    );
  }

  function openRuler() {
    let guide = null;
    openWidget(
      "ruler",
      "Ruler",
      `
        <label>Rotation<input id="rulerRotate" type="range" min="-180" max="180" value="0"></label>
        <label>Length<input id="rulerLength" type="range" min="220" max="680" value="390"></label>
      `,
      (widget) => {
        guide = createGuide("ruler-overlay");
        widget.querySelector("#rulerRotate").oninput = (e) =>
          (guide.style.transform = `rotate(${e.target.value}deg)`);
        widget.querySelector("#rulerLength").oninput = (e) =>
          (guide.style.width = e.target.value + "px");
        widget._cleanup = () => guide?.remove();
      },
    );
  }

  function openCompass() {
    openWidget(
      "compass",
      "Compass",
      `
        <label>Color<input id="compassColor" type="color" value="${shapeSettings.color}"></label>
        <label>Stroke<input id="compassSize" type="range" min="1" max="22" value="${shapeSettings.size}"></label>
        <button id="activateCompass">Activate Compass</button>
      `,
      (widget) => {
        widget.querySelector("#compassColor").oninput = (e) => {
          shapeSettings.color = e.target.value;
        };
        widget.querySelector("#compassSize").oninput = (e) => {
          shapeSettings.size = Number(e.target.value);
        };
        widget.querySelector("#activateCompass").onclick = () => {
          closePopovers();
          setActiveTool("compass");
          setStatus(
            "Compass activated â€” click and drag on the page to draw a circle",
          );
          widget.remove();
        };
      },
    );
  }

  function openSetSquare() {
    let guide = null;
    openWidget(
      "setsquare",
      "Set-Square",
      `
        <label>Triangle<select id="setSquareType"><option value="306090">30-60-90</option><option value="45">45-45-90</option></select></label>
        <label>Rotation<input id="setSquareRotate" type="range" min="-180" max="180" value="0"></label>
      `,
      (widget) => {
        guide = createGuide(
          "set-square-overlay",
          '<canvas width="300" height="220"></canvas>',
        );
        drawSetSquareCanvas(guide.querySelector("canvas"), "306090");
        widget.querySelector("#setSquareType").onchange = (e) =>
          drawSetSquareCanvas(guide.querySelector("canvas"), e.target.value);
        widget.querySelector("#setSquareRotate").oninput = (e) =>
          (guide.style.transform = `rotate(${e.target.value}deg)`);
        widget._cleanup = () => guide?.remove();
      },
    );
  }

  function formatTime(total) {
    const m = String(Math.floor(total / 60)).padStart(2, "0");
    const s = String(total % 60).padStart(2, "0");
    return `${m}:${s}`;
  }

  function openTimer() {
    openWidget(
      "timer",
      "Timer / Stopwatch",
      `
        <label>Countdown seconds<input id="timerSeconds" type="number" min="1" value="300"></label>
        <div class="compact-row"><button id="timerStart">Start</button><button id="timerPause">Pause</button><button id="timerReset">Reset</button></div>
        <div id="timerDisplay" class="widget-result">05:00</div>
        <div class="compact-row"><button id="swStart">Stopwatch</button><button id="swReset">Reset SW</button></div>
        <div id="swDisplay" class="widget-result">00:00</div>
      `,
      (widget) => {
        let timerId = null;
        let remaining = 300;
        let stopwatch = 0;
        let swId = null;
        const timerDisplay = widget.querySelector("#timerDisplay");
        const swDisplay = widget.querySelector("#swDisplay");
        widget.querySelector("#timerStart").onclick = () => {
          remaining =
            Number(widget.querySelector("#timerSeconds").value) || remaining;
          clearInterval(timerId);
          timerId = setInterval(() => {
            remaining = Math.max(0, remaining - 1);
            timerDisplay.textContent = formatTime(remaining);
            if (remaining === 0) clearInterval(timerId);
          }, 1000);
        };
        widget.querySelector("#timerPause").onclick = () =>
          clearInterval(timerId);
        widget.querySelector("#timerReset").onclick = () => {
          clearInterval(timerId);
          remaining =
            Number(widget.querySelector("#timerSeconds").value) || 300;
          timerDisplay.textContent = formatTime(remaining);
        };
        widget.querySelector("#swStart").onclick = () => {
          if (swId) {
            clearInterval(swId);
            swId = null;
            return;
          }
          swId = setInterval(() => {
            stopwatch++;
            swDisplay.textContent = formatTime(stopwatch);
          }, 1000);
        };
        widget.querySelector("#swReset").onclick = () => {
          stopwatch = 0;
          swDisplay.textContent = "00:00";
        };
        widget._cleanup = () => {
          clearInterval(timerId);
          clearInterval(swId);
        };
      },
    );
  }

  function drawWheelCanvas(canvas, names, angle = 0) {
    const ctx = canvas.getContext("2d");
    const w = canvas.width;
    const h = canvas.height;
    const cx = w / 2;
    const cy = h / 2;
    const r = Math.min(w, h) / 2 - 8;
    ctx.clearRect(0, 0, w, h);
    names.forEach((name, i) => {
      const start = angle + (i * Math.PI * 2) / names.length;
      const end = angle + ((i + 1) * Math.PI * 2) / names.length;
      ctx.beginPath();
      ctx.moveTo(cx, cy);
      ctx.arc(cx, cy, r, start, end);
      ctx.closePath();
      ctx.fillStyle = i % 2 ? "#38bdf8" : "#2563eb";
      ctx.fill();
      ctx.save();
      ctx.translate(cx, cy);
      ctx.rotate((start + end) / 2);
      ctx.fillStyle = "#fff";
      ctx.font = "800 12px Plus Jakarta Sans, Arial";
      ctx.fillText(name.slice(0, 14), r * 0.38, 4);
      ctx.restore();
    });
    ctx.fillStyle = "#facc15";
    ctx.beginPath();
    ctx.moveTo(cx + r - 2, cy);
    ctx.lineTo(cx + r + 18, cy - 8);
    ctx.lineTo(cx + r + 18, cy + 8);
    ctx.fill();
  }

  function openWheel() {
    openWidget(
      "wheel",
      "Spin Wheel",
      `
        <textarea id="wheelNames">Aarav\nDiya\nKabir\nMeera\nRohan</textarea>
        <canvas id="wheelCanvas" width="260" height="260"></canvas>
        <button id="spinWheelBtn">Spin</button>
        <div id="wheelResult" class="widget-result">Ready</div>
      `,
      (widget) => {
        const canvas = widget.querySelector("#wheelCanvas");
        const getNames = () =>
          widget
            .querySelector("#wheelNames")
            .value.split(/\n|,/)
            .map((n) => n.trim())
            .filter(Boolean);
        let angle = 0;
        drawWheelCanvas(canvas, getNames(), angle);
        widget.querySelector("#wheelNames").oninput = () =>
          drawWheelCanvas(canvas, getNames(), angle);
        widget.querySelector("#spinWheelBtn").onclick = () => {
          const names = getNames();
          if (!names.length) return;
          const start = performance.now();
          const duration = 1600;
          const extra = Math.random() * Math.PI * 8 + Math.PI * 8;
          const step = (now) => {
            const t = Math.min(1, (now - start) / duration);
            angle += ((1 - t) * extra) / 45;
            drawWheelCanvas(canvas, names, angle);
            if (t < 1) requestAnimationFrame(step);
            else {
              const index =
                Math.floor(
                  ((Math.PI * 2 - (angle % (Math.PI * 2))) / (Math.PI * 2)) *
                    names.length,
                ) % names.length;
              widget.querySelector("#wheelResult").textContent = names[index];
            }
          };
          requestAnimationFrame(step);
        };
      },
    );
  }

  function openSpotlight() {
    let spot = null;
    openWidget(
      "spotlight",
      "Spotlight Tool",
      `
        <label>Shape<select id="spotShape"><option value="circle">Circle</option><option value="rect">Rectangle</option></select></label>
        <label>Size<input id="spotSize" type="range" min="120" max="520" value="220"></label>
      `,
      (widget) => {
        spot = document.createElement("div");
        spot.className = "spotlight-hole";
        widgetLayer.appendChild(spot);
        makeDraggable(spot, spot);
        widget.querySelector("#spotShape").onchange = (e) =>
          spot.classList.toggle("rect", e.target.value === "rect");
        widget.querySelector("#spotSize").oninput = (e) => {
          spot.style.width = e.target.value + "px";
          spot.style.height = e.target.value + "px";
        };
        widget._cleanup = () => spot?.remove();
      },
    );
  }

  function openCurtain() {
    let curtain = null;
    openWidget(
      "curtain",
      "Screen Curtain",
      `
        <label>Reveal direction<select id="curtainDirection"><option value="vertical">Down</option><option value="horizontal">Across</option></select></label>
        <button id="curtainReset">Reset Curtain</button>
      `,
      (widget) => {
        curtain = document.createElement("div");
        curtain.className = "curtain-overlay";
        curtain.innerHTML = '<div class="curtain-handle"></div>';
        widgetLayer.appendChild(curtain);
        makeDraggable(curtain, curtain);
        const handle = curtain.querySelector(".curtain-handle");
        let resizing = false;
        handle.addEventListener("pointerdown", (event) => {
          resizing = true;
          handle.setPointerCapture(event.pointerId);
          event.stopPropagation();
        });
        handle.addEventListener("pointermove", (event) => {
          if (!resizing) return;
          const rect = curtain.getBoundingClientRect();
          if (
            widget.querySelector("#curtainDirection").value === "horizontal"
          ) {
            curtain.style.width =
              Math.max(80, event.clientX - rect.left) + "px";
          } else {
            curtain.style.height =
              Math.max(60, event.clientY - rect.top) + "px";
          }
        });
        handle.addEventListener("pointerup", () => {
          resizing = false;
        });
        widget.querySelector("#curtainReset").onclick = () => {
          curtain.style.width = "58vw";
          curtain.style.height = "42vh";
        };
        widget._cleanup = () => curtain?.remove();
      },
    );
  }

  function createStickyNote(color, text) {
    const note = document.createElement("div");
    note.className = "sticky-note";
    note.style.left = "34%";
    note.style.top = "24%";
    note.style.background = color;
    note.innerHTML = `<button aria-label="Close note">x</button><textarea>${text}</textarea>`;
    widgetLayer.appendChild(note);
    makeDraggable(note, note);
    note.querySelector("button").onclick = () => note.remove();
    note
      .querySelector("textarea")
      .addEventListener("pointerdown", (e) => e.stopPropagation());
  }

  function openNotes() {
    openWidget(
      "notes",
      "Sticky Notes",
      `
        <label>Color<input id="noteColor" type="color" value="#fef08a"></label>
        <textarea id="noteText">Remember this step</textarea>
        <button id="addNoteBtn">Add Note</button>
      `,
      (widget) => {
        widget.querySelector("#addNoteBtn").onclick = () =>
          createStickyNote(
            widget.querySelector("#noteColor").value,
            widget.querySelector("#noteText").value,
          );
      },
    );
  }

  function loadAttendanceList() {
    return remoteState.attendance.map((student) => Object.assign({}, student));
  }

  function saveAttendanceList(list) {
    remoteState.attendance = Array.isArray(list)
      ? list.map((student) => Object.assign({}, student))
      : [];
  }

  function openAttendance() {
    let students = loadAttendanceList();

    const widget = openWidget(
      "attendance",
      "Attendance",
      `
        <div class="compact-row">
          <input id="attendanceName" type="text" placeholder="Student name" />
          <button id="attendanceAddBtn">Add</button>
        </div>
        <div class="compact-row">
          <span class="attendance-summary" id="attendanceSummary">0 / 0 present</span>
          <button id="attendanceClearBtn" class="danger">Clear All</button>
        </div>
        <div class="attendance-list" id="attendanceList"></div>
      `,
      (widget) => {
        const listEl = widget.querySelector("#attendanceList");
        const summaryEl = widget.querySelector("#attendanceSummary");
        const nameInput = widget.querySelector("#attendanceName");

        function render() {
          listEl.innerHTML = "";
          students.forEach((student, index) => {
            const row = document.createElement("div");
            row.className =
              "attendance-row" + (student.present ? " present" : "");
            row.innerHTML = `
              <span class="name">${student.name}</span>
              <button data-toggle="${index}">${student.present ? "Present" : "Absent"}</button>
              <button data-remove="${index}" class="danger">x</button>
            `;
            listEl.appendChild(row);
          });
          const presentCount = students.filter((s) => s.present).length;
          summaryEl.textContent = `${presentCount} / ${students.length} present`;
          saveAttendanceList(students);
        }

        listEl.onclick = (e) => {
          const toggleIdx = e.target.dataset.toggle;
          const removeIdx = e.target.dataset.remove;
          if (toggleIdx !== undefined) {
            students[toggleIdx].present = !students[toggleIdx].present;
            render();
          } else if (removeIdx !== undefined) {
            students.splice(Number(removeIdx), 1);
            render();
          }
        };

        widget.querySelector("#attendanceAddBtn").onclick = () => {
          const name = nameInput.value.trim();
          if (!name) return;
          students.push({ name, present: true });
          nameInput.value = "";
          render();
        };
        nameInput.addEventListener("keydown", (e) => {
          if (e.key === "Enter")
            widget.querySelector("#attendanceAddBtn").click();
        });

        widget.querySelector("#attendanceClearBtn").onclick = () => {
          students = [];
          render();
        };

        render();
      },
    );

    return widget;
  }

  function openQr() {
    openWidget(
      "qr",
      "QR Code Generator",
      `
        <input id="qrText" type="text" value="${safeClassName()}" />
        <button id="qrMake">Generate QR</button>
        <div class="widget-result"><img id="qrImg" alt="QR code" width="180" height="180"></div>
      `,
      (widget) => {
        widget.querySelector("#qrMake").onclick = () => {
          const data = encodeURIComponent(
            widget.querySelector("#qrText").value || safeClassName(),
          );
          widget.querySelector("#qrImg").src =
            `https://api.qrserver.com/v1/create-qr-code/?size=180x180&data=${data}`;
        };
      },
    );
  }

  function openDice() {
    openWidget(
      "dice",
      "Dice / Random",
      `
        <div class="compact-row"><button id="rollOne">Roll 1 Die</button><button id="rollTwo">Roll 2 Dice</button></div>
        <div id="diceResult" class="widget-result">-</div>
        <div class="compact-row"><input id="rngMin" type="number" value="1"><input id="rngMax" type="number" value="100"></div>
        <button id="rngBtn">Random Number</button>
      `,
      (widget) => {
        const out = widget.querySelector("#diceResult");
        const roll = () => Math.floor(Math.random() * 6) + 1;
        widget.querySelector("#rollOne").onclick = () =>
          (out.textContent = String(roll()));
        widget.querySelector("#rollTwo").onclick = () =>
          (out.textContent = `${roll()} + ${roll()}`);
        widget.querySelector("#rngBtn").onclick = () => {
          const min = Number(widget.querySelector("#rngMin").value) || 0;
          const max = Number(widget.querySelector("#rngMax").value) || min + 1;
          out.textContent = String(
            Math.floor(Math.random() * (max - min + 1)) + min,
          );
        };
      },
    );
  }

  function ensureGridOverlay() {
    if (!gridOverlay || !stage.contains(gridOverlay)) {
      gridOverlay = document.createElement("div");
      gridOverlay.className = "grid-overlay";
      stage.appendChild(gridOverlay);
    }
    return gridOverlay;
  }

  function openGrid() {
    openWidget(
      "grid",
      "Graph / Grid Paper",
      `
        <div class="segmented">
          <button data-grid-mode="graph">Graph</button>
          <button data-grid-mode="ruled">Ruled</button>
          <button data-grid-mode="dots">Dots</button>
        </div>
        <button id="gridOff">Turn Off</button>
      `,
      (widget) => {
        // Restore highlighted state if a grid mode is already active
        const currentMode =
          gridOverlay && stage.contains(gridOverlay)
            ? gridOverlay.className.replace("grid-overlay", "").trim()
            : "";
        widget.querySelectorAll("[data-grid-mode]").forEach((b) => {
          b.classList.toggle("active", b.dataset.gridMode === currentMode);
        });

        widget.querySelectorAll("[data-grid-mode]").forEach((btn) => {
          btn.onclick = () => {
            const overlay = ensureGridOverlay();
            overlay.className = "grid-overlay " + btn.dataset.gridMode;
            widget
              .querySelectorAll("[data-grid-mode]")
              .forEach((b) => b.classList.toggle("active", b === btn));
            setStatus(btn.textContent.trim() + " grid enabled");
          };
        });
        widget.querySelector("#gridOff").onclick = () => {
          gridOverlay?.remove();
          gridOverlay = null;
          widget
            .querySelectorAll("[data-grid-mode]")
            .forEach((b) => b.classList.remove("active"));
          setStatus("Grid turned off");
        };
      },
    );
  }

  function openMagnifier() {
    let lens = null;
    let interval = null;
    openWidget(
      "magnifier",
      "Magnifier Lens",
      `
        <label>Zoom<input id="magnifierZoom" type="range" min="150" max="350" value="220"></label>
      `,
      (widget) => {
        lens = document.createElement("div");
        lens.className = "magnifier-lens";
        lens.innerHTML = '<canvas width="190" height="190"></canvas>';
        widgetLayer.appendChild(lens);
        makeDraggable(lens, lens, updateMagnifier);
        const update = () =>
          updateMagnifier(
            lens,
            Number(widget.querySelector("#magnifierZoom").value) / 100,
          );
        widget.querySelector("#magnifierZoom").oninput = update;
        interval = setInterval(update, isPerfMode() ? 220 : 120);
        update();
        widget._cleanup = () => {
          clearInterval(interval);
          lens?.remove();
        };
      },
    );
  }

  function updateMagnifier(lens, mag = 2.2) {
    if (!lens || !currentItem()) return;
    const canvas = lens.querySelector("canvas");
    const ctx = canvas.getContext("2d");
    const lensRect = lens.getBoundingClientRect();
    const stageRect = stage.getBoundingClientRect();
    const cx = lensRect.left + lensRect.width / 2;
    const cy = lensRect.top + lensRect.height / 2;
    const sx = (cx - stageRect.left) * (pdfCanvas.width / stageRect.width);
    const sy = (cy - stageRect.top) * (pdfCanvas.height / stageRect.height);
    const src = canvas.width / mag;
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    ctx.imageSmoothingEnabled = true;
    ctx.drawImage(
      pdfCanvas,
      sx - src / 2,
      sy - src / 2,
      src,
      src,
      0,
      0,
      canvas.width,
      canvas.height,
    );
    ctx.drawImage(
      drawCanvas,
      sx - src / 2,
      sy - src / 2,
      src,
      src,
      0,
      0,
      canvas.width,
      canvas.height,
    );
  }

  function openTextTool() {
    openWidget(
      "text",
      "Typed Text Tool",
      `
        <input id="textDefault" type="text" value="${textSettings.text}">
        <label>Font size<input id="textSize" type="range" min="12" max="80" value="${textSettings.size}"></label>
        <label>Color<input id="textColor" type="color" value="${textSettings.color}"></label>
        <div class="compact-row"><label><input id="textBold" type="checkbox"> Bold</label><label><input id="textItalic" type="checkbox"> Italic</label></div>
        <button id="activateTextTool">Place Text</button>
      `,
      (widget) => {
        const sync = () => {
          textSettings.text =
            widget.querySelector("#textDefault").value || "Text";
          textSettings.size = Number(widget.querySelector("#textSize").value);
          textSettings.color = widget.querySelector("#textColor").value;
          textSettings.bold = widget.querySelector("#textBold").checked;
          textSettings.italic = widget.querySelector("#textItalic").checked;
        };
        widget
          .querySelectorAll("input")
          .forEach((input) => input.addEventListener("input", sync));
        widget.querySelector("#activateTextTool").onclick = () => {
          sync();
          closePopovers();
          setActiveTool("text");
        };
      },
    );
  }

  function openTextEditor(point) {
    if (textEditor) {
      if (typeof textEditor.commit === "function") textEditor.commit();
      if (textEditor) textEditor.remove();
    }

    const editor = document.createElement("textarea");
    textEditor = editor;

    editor.className = "text-editor";
    editor.value = textSettings.text;
    editor.style.left = point.x * drawCanvas.clientWidth + "px";
    editor.style.top = point.y * drawCanvas.clientHeight + "px";
    editor.style.fontSize = textSettings.size + "px";
    editor.style.color = textSettings.color;
    editor.style.fontWeight = textSettings.bold ? "900" : "700";
    editor.style.fontStyle = textSettings.italic ? "italic" : "normal";
    stage.appendChild(editor);
    editor.focus();
    editor.select();

    editor.addEventListener("pointerdown", (event) => event.stopPropagation());
    editor.addEventListener("keydown", (event) => {
      if (event.ctrlKey && event.key === "Enter") editor.blur();
    });

    editor.commit = () => {
      if (!editor.parentElement) return; // already removed
      const text = editor.value.trim();
      if (text) {
        pushAnnotation({
          id: createId("text"),
          kind: "text",
          text,
          x: point.x,
          y: point.y,
          color: textSettings.color,
          sizeRatio: textSettings.size / Math.max(1, drawCanvas.clientWidth),
          bold: textSettings.bold,
          italic: textSettings.italic,
          opacity: 1,
        });
      }
      editor.remove();
      if (textEditor === editor) textEditor = null;
      drawAnnotations();
    };

    editor.addEventListener(
      "blur",
      () => {
        if (typeof editor.commit === "function") {
          editor.commit();
        }
      },
      { once: true },
    );
  }

  /* ============================================
       HANDWRITING → TEXT (lazy Tesseract.js OCR)
       ============================================ */
  let tesseractReadyPromise = null;
  function ensureTesseract() {
    if (window.Tesseract) return Promise.resolve(window.Tesseract);
    if (tesseractReadyPromise) return tesseractReadyPromise;
    tesseractReadyPromise = loadExternalScript(
      "https://unpkg.com/tesseract.js@5/dist/tesseract.min.js",
    )
      .then(() => {
        if (!window.Tesseract) throw new Error("Tesseract unavailable");
        return window.Tesseract;
      })
      .catch((err) => {
        tesseractReadyPromise = null;
        throw err;
      });
    return tesseractReadyPromise;
  }

  // Monotonic token so a new pointerdown (or re-invoke) cancels an in-flight run.
  let inkToTextToken = 0;
  function cancelInkToText() {
    inkToTextToken++;
  }

  // Collect the freehand strokes in the current selection (OCR source).
  function selectedFreehandStrokes() {
    return getSelectedObjects().filter(
      (o) =>
        Array.isArray(o.points) &&
        o.points.length >= 2 &&
        o.kind !== "image" &&
        o.kind !== "text" &&
        o.kind !== "shape" &&
        o.kind !== "line",
    );
  }

  // Rasterize the given strokes onto a padded, ≥minSide px, black-on-white canvas.
  function rasterizeStrokesForOcr(strokes, minSide = 320) {
    const w = Math.max(1, drawCanvas.clientWidth);
    const h = Math.max(1, drawCanvas.clientHeight);
    const bounds = unionBounds(strokes.map((s) => getObjectBounds(s, w, h)));
    if (!bounds) return null;
    const pad = 12;
    const bx = Math.max(0, bounds.x - pad);
    const by = Math.max(0, bounds.y - pad);
    const bw = Math.min(w - bx, bounds.width + pad * 2);
    const bh = Math.min(h - by, bounds.height + pad * 2);
    if (bw <= 0 || bh <= 0) return null;
    const scale = Math.max(1, minSide / Math.max(1, Math.min(bw, bh)));
    const outW = Math.round(bw * scale);
    const outH = Math.round(bh * scale);
    const off = document.createElement("canvas");
    off.width = outW;
    off.height = outH;
    const octx = off.getContext("2d");
    octx.fillStyle = "#ffffff";
    octx.fillRect(0, 0, outW, outH);
    octx.save();
    octx.scale(scale, scale);
    octx.translate(-bx, -by);
    // Force pure black, full-opacity ink so colour choices don't hurt OCR.
    for (const s of strokes) {
      const dark = Object.assign({}, s, {
        color: "#000000",
        opacity: 1,
        tool: s.tool || "pen",
      });
      drawStroke(octx, dark, w, h);
    }
    octx.restore();
    // Map the (already-canvas-pixel) bbox origin back to normalized board coords.
    return {
      canvas: off,
      originX: bx / w,
      originY: by / h,
      boardW: w,
      boardH: h,
    };
  }

  async function convertSelectedInkToText(lang) {
    const strokes = selectedFreehandStrokes();
    if (!strokes.length) {
      setStatus("Select handwriting first");
      return;
    }
    const language = lang || "eng";
    const token = ++inkToTextToken;
    setStatus("Loading OCR engine…");
    let Tesseract;
    try {
      Tesseract = await ensureTesseract();
    } catch (e) {
      if (token !== inkToTextToken) return;
      setStatus("OCR offline — connect to load recognizer");
      return;
    }
    if (token !== inkToTextToken) return;

    const raster = rasterizeStrokesForOcr(strokes);
    if (!raster) {
      setStatus("Nothing to recognize");
      return;
    }

    let recognized = "";
    try {
      setStatus("Recognizing handwriting…");
      const result = await Tesseract.recognize(raster.canvas, language, {
        logger: () => {},
      });
      recognized =
        result && result.data && typeof result.data.text === "string"
          ? result.data.text.replace(/\s+/g, " ").trim()
          : "";
    } catch (e) {
      if (token !== inkToTextToken) return;
      setStatus("Recognition failed");
      return;
    }
    if (token !== inkToTextToken) return;

    if (!recognized) {
      setStatus("No readable text found");
      return;
    }

    // Commit: delete source strokes as one history entry, then push the text object.
    const ids = new Set(strokes.map((s) => s.id));
    const pageList = pageStrokes();
    const removed = [];
    for (let i = pageList.length - 1; i >= 0; i--) {
      if (ids.has(pageList[i].id)) {
        removed.unshift({ index: i, stroke: pageList[i] });
        pageList.splice(i, 1);
      }
    }
    strokesBaseValid = false;
    if (removed.length)
      pushToHistory(currentPageId(), { type: "delete", removed });
    redoHistory[currentPageId()] = [];

    const textObj = {
      id: createId("text"),
      kind: "text",
      text: recognized,
      x: raster.originX,
      y: raster.originY,
      color: textSettings.color,
      sizeRatio: textSettings.size / Math.max(1, drawCanvas.clientWidth),
      bold: textSettings.bold,
      italic: textSettings.italic,
      opacity: 1,
    };
    selectedObjectIds = [];
    closeObjectEditor();
    pushAnnotation(textObj);
    setStatus(
      `Converted ${removed.length} stroke${removed.length === 1 ? "" : "s"} to text`,
    );
    autoSaveLight("Ink to text");
    drawAnnotations();
    renderThumbnailsSoon();
  }

  /* ============================================
       FULL GOOGLE CHROME IN-APP BROWSER WIDGET
       ============================================ */
  let webBrowserWidget = null;
  let chromeTabs = [
    {
      id: "tab_1",
      title: "Google Search",
      url: "https://www.google.com/search?igu=1",
      active: true,
    },
  ];
  let activeTabId = "tab_1";

  async function fetchRealTopicImage(query) {
    if (!query) return null;

    // Try 1: Wikipedia API for topic image
    try {
      const wikiUrl = `https://en.wikipedia.org/w/api.php?action=query&generator=search&gsrsearch=${encodeURIComponent(query)}&gsrlimit=3&prop=pageimages&piprop=original|thumbnail&pithumbsize=1200&format=json&origin=*`;
      const res = await fetch(wikiUrl);
      const data = await res.json();
      const pages = data.query?.pages ? Object.values(data.query.pages) : [];
      for (const page of pages) {
        const img = page.original?.source || page.thumbnail?.source;
        if (
          img &&
          !img.includes("logo") &&
          !img.includes("icon") &&
          !img.includes(".svg")
        )
          return img;
      }
    } catch (e) {
      console.warn("Wikipedia image fetch error:", e);
    }

    // Try 2: Wikimedia Commons search
    try {
      const commonsUrl = `https://commons.wikimedia.org/w/api.php?action=query&generator=search&gsrsearch=${encodeURIComponent(query)}&gsrnamespace=6&gsrlimit=3&prop=imageinfo&iiprop=url|size&iiurlwidth=1200&format=json&origin=*`;
      const res2 = await fetch(commonsUrl);
      const data2 = await res2.json();
      const pages2 = data2.query?.pages ? Object.values(data2.query.pages) : [];
      for (const page of pages2) {
        const info = page.imageinfo?.[0];
        if (
          info?.url &&
          !info.url.includes(".svg") &&
          info.width > 200 &&
          info.height > 200
        ) {
          return info.thumburl || info.url;
        }
      }
    } catch (e) {
      console.warn("Commons image fetch error:", e);
    }

    return null;
  }

  // ============================================
  // DRAW OVER IMAGE MODE
  // When active: clicking on an image stroke doesn't select it,
  // draw tool stays active, allows writing over images.
  // ============================================
  let _drawOverImageMode = false;

  function toggleDrawOverImageMode(forceState = null) {
    _drawOverImageMode = forceState !== null ? forceState : !_drawOverImageMode;
    document.body.classList.toggle("draw-over-image-mode", _drawOverImageMode);

    const btn = document.getElementById("drawOverImgBtn");
    if (btn) btn.classList.toggle("active", _drawOverImageMode);

    if (_drawOverImageMode) {
      // Switch to pen/draw tool automatically
      if (
        currentTool !== "pen" &&
        currentTool !== "pencil" &&
        currentTool !== "highlighter"
      ) {
        setTool("pen");
      }
    }
  }
  window.toggleDrawOverImageMode = toggleDrawOverImageMode;

  // Show "Draw Over Image" button when image stroke is selected
  function updateDrawOverImageBtn() {
    const btn = document.getElementById("drawOverImgBtn");
    if (!btn) return;
    const primaryObj =
      selectedObjectIds.length === 1
        ? pageStrokes().find((s) => s.id === selectedObjectIds[0])
        : null;
    const hasImageSelected = primaryObj?.kind === "image";
    btn.style.display =
      hasImageSelected || _drawOverImageMode ? "flex" : "none";
    if (!hasImageSelected && !_drawOverImageMode) {
      toggleDrawOverImageMode(false);
    }
  }
  window.updateDrawOverImageBtn = updateDrawOverImageBtn;

  // Patch hit-testing: in draw-over mode, image strokes are transparent to pointer
  const _origHitTest =
    typeof hitTestObject === "function" ? hitTestObject : null;

  function openWebBrowser() {
    if (webBrowserWidget) {
      webBrowserWidget.style.display =
        webBrowserWidget.style.display === "none" ? "flex" : "none";
      if (webBrowserWidget.style.display === "flex") {
        bringForward(webBrowserWidget);
        document.getElementById("chromeOmnibox")?.focus();
      }
      return;
    }

    webBrowserWidget = document.createElement("div");
    webBrowserWidget.id = "webBrowserWidget";
    webBrowserWidget.className = "floating-widget chrome-browser-widget";
    webBrowserWidget.style.cssText =
      "position:absolute; top:60px; right:40px; left:auto; width:680px; height:520px; min-width:440px; min-height:340px; max-width:92vw; max-height:85vh; display:flex; flex-direction:column; background:#1e1e24; border:1px solid rgba(255,255,255,0.18); border-radius:14px; box-shadow:0 24px 60px rgba(0,0,0,0.7); z-index:1200; overflow:hidden; resize:both;";

    renderChromeUI();
    widgetLayer.appendChild(webBrowserWidget);
    makeDraggable(
      webBrowserWidget,
      webBrowserWidget.querySelector(".chrome-tab-bar"),
    );
  }

  function renderChromeUI() {
    if (!webBrowserWidget) return;

    const activeTab =
      chromeTabs.find((t) => t.id === activeTabId) || chromeTabs[0];

    webBrowserWidget.innerHTML = `
        <!-- Chrome Top Window & Tab Bar -->
        <div class="chrome-tab-bar" style="display:flex; align-items:center; background:#18181c; padding:6px 10px 0 10px; cursor:grab; user-select:none; border-bottom:1px solid rgba(255,255,255,0.06);">


          <div class="chrome-tabs-list" style="display:flex; align-items:center; gap:4px; flex:1; overflow-x:auto;">
            ${chromeTabs
              .map(
                (tab) => `
              <div class="chrome-tab ${tab.id === activeTabId ? "active" : ""}" data-tab-id="${tab.id}" style="display:flex; align-items:center; gap:8px; padding:6px 14px; border-radius:10px 10px 0 0; background:${tab.id === activeTabId ? "#2b2a33" : "transparent"}; color:${tab.id === activeTabId ? "#fff" : "#94a3b8"}; font-size:12px; font-weight:600; cursor:pointer; max-width:180px; min-width:110px; transition:all 0.15s;">
                <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="#38bdf8" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" style="flex-shrink:0;"><circle cx="12" cy="12" r="10"></circle><line x1="2" y1="12" x2="22" y2="12"></line><path d="M12 2a15.3 15.3 0 0 1 4 10 15.3 15.3 0 0 1-4 10 15.3 15.3 0 0 1-4-10 15.3 15.3 0 0 1 4-10z"></path></svg>
                <span style="white-space:nowrap; overflow:hidden; text-overflow:ellipsis; flex:1;">${escapeHtml(tab.title)}</span>
                ${chromeTabs.length > 1 ? `<span class="chrome-close-tab" data-close-id="${tab.id}" style="font-size:14px; opacity:0.6; line-height:1;" title="Close tab">&times;</span>` : ""}
              </div>
            `,
              )
              .join("")}
            <button type="button" id="chromeNewTabBtn" style="background:transparent; border:none; color:#94a3b8; padding:4px 8px; border-radius:6px; cursor:pointer; display:flex; align-items:center;" title="New Tab"><svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><line x1="12" y1="5" x2="12" y2="19"></line><line x1="5" y1="12" x2="19" y2="12"></line></svg></button>
          </div>


          <!-- Windows Style Window Action Buttons (Top Right) -->
          <div style="display:flex; align-items:center; margin-left:auto; height:34px;">
            <button type="button" id="chromeMinWin" style="background:transparent; border:none; color:#cbd5e1; width:34px; height:32px; display:flex; align-items:center; justify-content:center; cursor:pointer; font-size:14px; transition:background 0.15s;" title="Minimize" onmouseover="this.style.background='rgba(255,255,255,0.1)'" onmouseout="this.style.background='transparent'">
              <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><line x1="5" y1="12" x2="19" y2="12"></line></svg>
            </button>
            <button type="button" id="chromeMaxWin" style="background:transparent; border:none; color:#cbd5e1; width:34px; height:32px; display:flex; align-items:center; justify-content:center; cursor:pointer; font-size:12px; transition:background 0.15s;" title="Maximize / Restore" onmouseover="this.style.background='rgba(255,255,255,0.1)'" onmouseout="this.style.background='transparent'">
              <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="3" width="18" height="18" rx="2" ry="2"></rect></svg>
            </button>
            <button type="button" id="chromeCloseWin" style="background:transparent; border:none; color:#cbd5e1; width:36px; height:32px; display:flex; align-items:center; justify-content:center; cursor:pointer; font-size:15px; transition:background 0.15s; border-radius:0 12px 0 0;" title="Close" onmouseover="this.style.background='#ef4444'; this.style.color='#fff'" onmouseout="this.style.background='transparent'; this.style.color='#cbd5e1'">
              <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><line x1="18" y1="6" x2="6" y2="18"></line><line x1="6" y1="6" x2="18" y2="18"></line></svg>
            </button>
          </div>
        </div>

        <!-- Chrome Navigation & Omnibox Bar -->
        <div style="display:flex; align-items:center; gap:8px; padding:8px 12px; background:#2b2a33; border-bottom:1px solid rgba(255,255,255,0.08);">
          <button type="button" id="chromeBackBtn" style="background:transparent; border:none; color:#cbd5e1; cursor:pointer; padding:4px; display:flex; align-items:center;" title="Back"><svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><line x1="19" y1="12" x2="5" y2="12"></line><polyline points="12 19 5 12 12 5"></polyline></svg></button>
          <button type="button" id="chromeForwardBtn" style="background:transparent; border:none; color:#64748b; cursor:pointer; padding:4px; display:flex; align-items:center;" title="Forward"><svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><line x1="5" y1="12" x2="19" y2="12"></line><polyline points="12 5 19 12 12 19"></polyline></svg></button>
          <button type="button" id="chromeReloadBtn" style="background:transparent; border:none; color:#cbd5e1; cursor:pointer; padding:4px; display:flex; align-items:center;" title="Reload"><svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><polyline points="23 4 23 10 17 10"></polyline><path d="M20.49 15a9 9 0 1 1-2.12-9.36L23 10"></path></svg></button>
          <button type="button" id="chromeHomeBtn" style="background:transparent; border:none; color:#cbd5e1; cursor:pointer; padding:4px; display:flex; align-items:center;" title="Home"><svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M3 9l9-7 9 7v11a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"></path><polyline points="9 22 9 12 15 12 15 22"></polyline></svg></button>

          <!-- Omnibox (Address & Search Bar) -->
          <div style="flex:1; display:flex; align-items:center; background:#1c1b22; border:1px solid rgba(255,255,255,0.12); border-radius:20px; padding:0 12px; height:34px; gap:8px;">
            <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="#22c55e" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="11" width="18" height="11" rx="2" ry="2"></rect><path d="M7 11V7a5 5 0 0 1 10 0v4"></path></svg>
            <input type="text" id="chromeOmnibox" value="${escapeHtml(activeTab.url)}" placeholder="Search Google or type a URL" style="flex:1; background:transparent; border:none; outline:none; color:#f8fafc; font-size:12.5px;" />
            <button type="button" id="chromeSearchGoBtn" style="background:transparent; border:none; color:#38bdf8; cursor:pointer; padding:2px; display:flex; align-items:center;"><svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><circle cx="11" cy="11" r="8"></circle><line x1="21" y1="21" x2="16.65" y2="16.65"></line></svg></button>
          </div>

          <!-- Whiteboard Pin Controls -->
          <button type="button" id="chromePinImgBtn" style="background:linear-gradient(135deg, #16a34a, #059669); border:none; color:#fff; border-radius:8px; padding:6px 14px; font-size:11.5px; font-weight:800; cursor:pointer; display:flex; align-items:center; gap:6px; white-space:nowrap; box-shadow:0 2px 8px rgba(22,163,74,0.4);" title="Add current Google Search / Diagram to Board">
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M23 19a2 2 0 0 1-2 2H3a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h4l2-3h6l2 3h4a2 2 0 0 1 2 2z"></path><circle cx="12" cy="13" r="4"></circle></svg> 📸 Add to Board
          </button>
        </div>

        <!-- Chrome Bookmarks & Browser Zoom Controls -->
        <div style="display:flex; align-items:center; justify-space-between; gap:12px; padding:4px 14px; background:#23222a; font-size:11px; color:#94a3b8; border-bottom:1px solid rgba(255,255,255,0.05); overflow-x:auto;">
          <div style="display:flex; align-items:center; gap:12px;">
            <span style="font-weight:700; color:#64748b;">Bookmarks:</span>
            <button type="button" class="chrome-bookmark" data-url="https://www.google.com/search?igu=1" style="background:transparent; border:none; color:#38bdf8; cursor:pointer; display:flex; align-items:center; gap:4px; font-size:11px;"><svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><circle cx="11" cy="11" r="8"></circle><line x1="21" y1="21" x2="16.65" y2="16.65"></line></svg> Google Search</button>
            <button type="button" class="chrome-bookmark" data-url="https://www.google.com/imghp?igu=1" style="background:transparent; border:none; color:#e2e8f0; cursor:pointer; display:flex; align-items:center; gap:4px; font-size:11px;"><svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="3" width="18" height="18" rx="2" ry="2"></rect><circle cx="8.5" cy="8.5" r="1.5"></circle><polyline points="21 15 16 10 5 21"></polyline></svg> Google Images</button>
            <button type="button" class="chrome-bookmark" data-url="https://en.m.wikipedia.org" style="background:transparent; border:none; color:#e2e8f0; cursor:pointer; display:flex; align-items:center; gap:4px; font-size:11px;"><svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M2 3h6a4 4 0 0 1 4 4v14a3 3 0 0 0-3-3H2z"></path><path d="M22 3h-6a4 4 0 0 0-4 4v14a3 3 0 0 1 3-3h7z"></path></svg> Wikipedia</button>
            <button type="button" class="chrome-bookmark" data-url="https://duckduckgo.com" style="background:transparent; border:none; color:#e2e8f0; cursor:pointer; display:flex; align-items:center; gap:4px; font-size:11px;"><svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="10"></circle><line x1="2" y1="12" x2="22" y2="12"></line><path d="M12 2a15.3 15.3 0 0 1 4 10 15.3 15.3 0 0 1-4 10 15.3 15.3 0 0 1-4-10 15.3 15.3 0 0 1 4-10z"></path></svg> DuckDuckGo</button>
          </div>

          <!-- Built-in Browser Zoom-in & Zoom-out Controls -->
          <div style="display:flex; align-items:center; background:#18171f; border:1px solid rgba(255,255,255,0.12); border-radius:12px; padding:1px 6px; gap:4px; height:24px; flex-shrink:0;">
            <span style="font-size:10px; font-weight:700; color:#64748b; margin-right:2px;">Zoom:</span>
            <button type="button" id="chromeZoomOutBtn" style="background:rgba(255,255,255,0.06); border:1px solid rgba(255,255,255,0.1); color:#f8fafc; border-radius:4px; width:20px; height:18px; display:flex; align-items:center; justify-content:center; cursor:pointer; font-size:12px; font-weight:800; line-height:1;" title="Zoom Out Browser">-</button>
            <span id="chromeZoomLevel" style="font-size:10.5px; font-weight:800; color:#38bdf8; min-width:34px; text-align:center;">100%</span>
            <button type="button" id="chromeZoomInBtn" style="background:rgba(255,255,255,0.06); border:1px solid rgba(255,255,255,0.1); color:#f8fafc; border-radius:4px; width:20px; height:18px; display:flex; align-items:center; justify-content:center; cursor:pointer; font-size:12px; font-weight:800; line-height:1;" title="Zoom In Browser">+</button>
            <button type="button" id="chromeZoomResetBtn" style="background:transparent; border:none; color:#94a3b8; padding:0 3px; cursor:pointer; font-size:9.5px; font-weight:700;" title="Reset Browser Zoom">Reset</button>
          </div>
        </div>

        <!-- Chrome Interactive Viewport & Live Google Search -->
        <div style="flex:1; position:relative; background:#ffffff; overflow:hidden;">
          <div class="chrome-resize-grip" style="position:absolute; bottom:2px; right:2px; width:14px; height:14px; cursor:se-resize; z-index:10; pointer-events:none; border-right:2px solid rgba(56,189,248,0.7); border-bottom:2px solid rgba(56,189,248,0.7);"></div>
          <iframe id="chromeFrame" src="${escapeHtml(activeTab.url)}" style="width:100%; height:100%; border:none; background:#ffffff;" allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture" allowfullscreen></iframe>
        </div>
      `;

    bindChromeEvents();
    refreshIcons(webBrowserWidget);
  }

  let browserZoomLevel = 1.0;

  function applyBrowserZoom() {
    const frame = document.getElementById("chromeFrame");
    const zoomDisplay = document.getElementById("chromeZoomLevel");
    if (zoomDisplay)
      zoomDisplay.textContent = Math.round(browserZoomLevel * 100) + "%";
    if (!frame) return;
    frame.style.transformOrigin = "top left";
    frame.style.transform = `scale(${browserZoomLevel})`;
    frame.style.width = `${100 / browserZoomLevel}%`;
    frame.style.height = `${100 / browserZoomLevel}%`;
  }

  function bindChromeEvents() {
    if (!webBrowserWidget) return;
    applyBrowserZoom();

    const zoomInBtn = webBrowserWidget.querySelector("#chromeZoomInBtn");
    const zoomOutBtn = webBrowserWidget.querySelector("#chromeZoomOutBtn");
    const zoomResetBtn = webBrowserWidget.querySelector("#chromeZoomResetBtn");

    if (zoomInBtn) {
      zoomInBtn.onclick = () => {
        browserZoomLevel = Math.min(2.5, +(browserZoomLevel + 0.15).toFixed(2));
        applyBrowserZoom();
      };
    }
    if (zoomOutBtn) {
      zoomOutBtn.onclick = () => {
        browserZoomLevel = Math.max(0.4, +(browserZoomLevel - 0.15).toFixed(2));
        applyBrowserZoom();
      };
    }
    if (zoomResetBtn) {
      zoomResetBtn.onclick = () => {
        browserZoomLevel = 1.0;
        applyBrowserZoom();
      };
    }

    const omnibox = webBrowserWidget.querySelector("#chromeOmnibox");
    const searchGoBtn = webBrowserWidget.querySelector("#chromeSearchGoBtn");
    const closeWin = webBrowserWidget.querySelector("#chromeCloseWin");
    const minWin = webBrowserWidget.querySelector("#chromeMinWin");
    const maxWin = webBrowserWidget.querySelector("#chromeMaxWin");
    const reloadBtn = webBrowserWidget.querySelector("#chromeReloadBtn");
    const backBtn = webBrowserWidget.querySelector("#chromeBackBtn");
    const homeBtn = webBrowserWidget.querySelector("#chromeHomeBtn");
    const newTabBtn = webBrowserWidget.querySelector("#chromeNewTabBtn");
    const pinImgBtn = webBrowserWidget.querySelector("#chromePinImgBtn");
    const frame = webBrowserWidget.querySelector("#chromeFrame");

    if (closeWin)
      closeWin.onclick = () => {
        webBrowserWidget.style.display = "none";
      };
    let isMaximized = false;
    let prevStyle = "";

    if (minWin)
      minWin.onclick = () => {
        webBrowserWidget.style.display = "none";
      };
    if (maxWin) {
      maxWin.onclick = () => {
        if (!isMaximized) {
          prevStyle = webBrowserWidget.style.cssText;
          webBrowserWidget.style.cssText =
            "position:absolute; top:40px; left:2vw; width:96vw; height:88vh; display:flex; flex-direction:column; background:#1e1e24; border:1px solid rgba(255,255,255,0.18); border-radius:14px; box-shadow:0 24px 60px rgba(0,0,0,0.8); z-index:1200; overflow:hidden;";
          isMaximized = true;
        } else {
          webBrowserWidget.style.cssText =
            prevStyle ||
            "position:absolute; top:60px; right:40px; left:auto; width:680px; height:520px; min-width:440px; min-height:340px; max-width:92vw; max-height:85vh; display:flex; flex-direction:column; background:#1e1e24; border:1px solid rgba(255,255,255,0.18); border-radius:14px; box-shadow:0 24px 60px rgba(0,0,0,0.7); z-index:1200; overflow:hidden; resize:both;";
          isMaximized = false;
        }
      };
    }

    const navigateChrome = (targetUrl) => {
      let url = targetUrl.trim();
      if (!url) return;

      if (!url.startsWith("http://") && !url.startsWith("https://")) {
        if (url.includes(".") && !url.includes(" ")) {
          url = "https://" + url;
        } else {
          url =
            "https://www.google.com/search?q=" +
            encodeURIComponent(url) +
            "&igu=1";
        }
      }

      const tab = chromeTabs.find((t) => t.id === activeTabId);
      if (tab) {
        tab.url = url;
        tab.title = url.includes("google.com/search")
          ? "Google Search: " + (new URL(url).searchParams.get("q") || "")
          : url.replace(/^https?:\/\//, "").split("/")[0];
      }
      renderChromeUI();
    };

    if (searchGoBtn) searchGoBtn.onclick = () => navigateChrome(omnibox.value);
    if (omnibox)
      omnibox.onkeydown = (e) => {
        if (e.key === "Enter") navigateChrome(omnibox.value);
      };

    if (reloadBtn)
      reloadBtn.onclick = () => {
        if (frame) frame.src = frame.src;
      };
    if (backBtn)
      backBtn.onclick = () => {
        try {
          frame.contentWindow.history.back();
        } catch (e) {
          navigateChrome("https://www.google.com/search?igu=1");
        }
      };
    if (homeBtn)
      homeBtn.onclick = () =>
        navigateChrome("https://www.google.com/search?igu=1");

    if (newTabBtn) {
      newTabBtn.onclick = () => {
        const newId = "tab_" + Date.now();
        chromeTabs.push({
          id: newId,
          title: "New Tab",
          url: "https://www.google.com/search?igu=1",
          active: true,
        });
        activeTabId = newId;
        renderChromeUI();
      };
    }

    webBrowserWidget.querySelectorAll(".chrome-tab").forEach((tabEl) => {
      tabEl.onclick = (e) => {
        if (e.target.classList.contains("chrome-close-tab")) return;
        activeTabId = tabEl.dataset.tabId;
        renderChromeUI();
      };
    });

    webBrowserWidget
      .querySelectorAll(".chrome-close-tab")
      .forEach((closeEl) => {
        closeEl.onclick = (e) => {
          e.stopPropagation();
          const idToClose = closeEl.dataset.closeId;
          if (chromeTabs.length <= 1) return;
          chromeTabs = chromeTabs.filter((t) => t.id !== idToClose);
          if (activeTabId === idToClose) activeTabId = chromeTabs[0].id;
          renderChromeUI();
        };
      });

    webBrowserWidget.querySelectorAll(".chrome-bookmark").forEach((bm) => {
      bm.onclick = () => navigateChrome(bm.dataset.url);
    });

    if (pinImgBtn) {
      pinImgBtn.onclick = async () => {
        const tab = chromeTabs.find((t) => t.id === activeTabId);
        const currentUrl = tab?.url || "";
        let topic = "Periodic Table";

        if (currentUrl.includes("q=")) {
          try {
            topic = new URL(currentUrl).searchParams.get("q") || topic;
          } catch (e) {}
        }

        setStatus(`Fetching diagram for "${topic}"...`);
        let realImg = await fetchRealTopicImage(topic);

        if (realImg) {
          addImageToCurrentSlide(realImg);
          setStatus(`INFI-BOARD: Diagram for "${topic}" added to slide!`);
        } else {
          setStatus(
            `Could not find image for "${topic}". Try a more specific search term.`,
          );
        }
      };
    }
  }

  function addTextToCurrentSlide(text) {
    if (!text) return;
    const textStroke = {
      id: createId("text"),
      kind: "text",
      text: text,
      x: 0.2,
      y: 0.3,
      sizeRatio: 0.02,
      color: "#f8fafc",
      strokeColor: "#38bdf8",
      rotation: 0,
      opacity: 1,
      locked: false,
    };
    const strokes = pageStrokes();
    strokes.push(textStroke);
    pushEditHistory([{ id: textStroke.id, stroke: null }], "Text pinned");
    setTool("select");
    selectObject(textStroke, false);
    openObjectEditor();
    strokesBaseValid = false;
    drawAnnotations();
    autoSaveLight("Text pinned");
    renderThumbnailsSoon();
  }

  /* ============================================
       2. SMART MATH GRAPH PLOTTER & FUNCTION VISUALIZER
       ============================================ */
  let graphPlotterWidget = null;
  let currentGraphEq = "y = x^2";

  /* ============================================
       DESMOS-STYLE MULTI-FUNCTION GRAPHING ENGINE
       ============================================ */
  let desmosExpressions = [
    { id: 1, eq: "y = x^2", color: "#ef4444", visible: true },
    { id: 2, eq: "y = sin(x)", color: "#38bdf8", visible: true },
  ];
  let desmosNextId = 3;
  let graphPanX = 0;
  let graphPanY = 0;
  let graphZoom = 1.0;
  let graphHoverPoint = null;

  const DESMOS_COLORS = [
    "#ef4444",
    "#38bdf8",
    "#10b981",
    "#a855f7",
    "#f97316",
    "#eab308",
    "#ec4899",
  ];
  let activeDesmosInput = null;

  function openGraphPlotter() {
    if (graphPlotterWidget) {
      graphPlotterWidget.style.display =
        graphPlotterWidget.style.display === "none" ? "flex" : "none";
      if (graphPlotterWidget.style.display === "flex") {
        bringForward(graphPlotterWidget);
        renderDesmosGraph();
      }
      return;
    }

    graphPlotterWidget = document.createElement("div");
    graphPlotterWidget.id = "graphPlotterWidget";
    graphPlotterWidget.className = "floating-widget math-graph-widget";
    graphPlotterWidget.style.cssText =
      "position:absolute; top:50px; right:40px; width:820px; height:560px; display:flex; flex-direction:column; background:#0f172a; border:1px solid rgba(56,189,248,0.25); border-radius:14px; box-shadow:0 24px 60px rgba(0,0,0,0.8); z-index:1200; overflow:hidden; resize:both;";

    graphPlotterWidget.innerHTML = `
        <div class="widget-head" style="display:flex; align-items:center; justify-space-between; padding:10px 14px; background:rgba(2,6,23,0.9); border-bottom:1px solid rgba(255,255,255,0.08); cursor:grab; user-select:none;">
          <div style="display:flex; align-items:center; gap:8px; font-weight:700; font-size:13.5px; color:#f8fafc;">
            <i data-lucide="line-chart" style="width:16px; height:16px; color:#38bdf8;"></i>
            <span>Desmos Math Graphing Calculator</span>
            <button type="button" id="toggleDesmosKeypadBtn" style="margin-left:12px; padding:3px 10px; border-radius:6px; background:rgba(56,189,248,0.15); border:1px solid rgba(56,189,248,0.3); color:#38bdf8; font-size:11px; font-weight:700; cursor:pointer; display:flex; align-items:center; gap:5px;"><i data-lucide="keyboard" style="width:13px; height:13px;"></i> ⌨ Math Keypad</button>
          </div>
          <div style="display:flex; align-items:center; gap:6px; margin-left:auto;">
            <button type="button" id="graphPinBtn" style="height:30px; padding:0 12px; border-radius:7px; background:linear-gradient(135deg, #16a34a, #059669); border:none; color:#fff; font-weight:800; font-size:11.5px; cursor:pointer; display:flex; align-items:center; gap:5px;">
              <i data-lucide="image-plus" style="width:13px; height:13px;"></i> 📌 Insert Graph to Slide
            </button>
            <button type="button" id="graphMinWin" style="background:transparent; border:none; color:#cbd5e1; width:30px; height:30px; display:flex; align-items:center; justify-content:center; cursor:pointer;" title="Minimize"><i data-lucide="minus" style="width:14px; height:14px;"></i></button>
            <button type="button" id="graphCloseWin" style="background:transparent; border:none; color:#cbd5e1; width:32px; height:30px; display:flex; align-items:center; justify-content:center; cursor:pointer;" title="Close" onmouseover="this.style.background='#ef4444'; this.style.color='#fff'" onmouseout="this.style.background='transparent'; this.style.color='#cbd5e1'"><i data-lucide="x" style="width:15px; height:15px;"></i></button>
          </div>
        </div>

        <div style="flex:1; display:flex; overflow:hidden;">
          <!-- Left Expression Panel (Desmos Style Sidebar) -->
          <div style="width:260px; background:#1e293b; border-right:1px solid rgba(255,255,255,0.08); display:flex; flex-direction:column;">
            <div style="padding:10px; border-bottom:1px solid rgba(255,255,255,0.06); display:flex; justify-content:space-between; align-items:center;">
              <span style="font-weight:800; font-size:12px; color:#38bdf8; text-transform:uppercase; letter-spacing:0.5px;">Expressions</span>
              <button type="button" id="addExpressionBtn" style="padding:4px 10px; border-radius:6px; background:rgba(56,189,248,0.15); border:1px solid rgba(56,189,248,0.3); color:#38bdf8; font-weight:700; font-size:11px; cursor:pointer; display:flex; align-items:center; gap:4px;">
                <i data-lucide="plus" style="width:12px; height:12px;"></i> Add Line
              </button>
            </div>

            <div id="desmosExpressionList" style="flex:1; overflow-y:auto; padding:8px; display:flex; flex-direction:column; gap:8px;">
              <!-- Dynamic Expressions -->
            </div>

            <!-- Quick Presets Bar -->
            <div style="padding:8px; background:rgba(15,23,42,0.8); border-top:1px solid rgba(255,255,255,0.06); display:flex; flex-wrap:wrap; gap:4px;">
              <span style="font-size:10px; font-weight:700; color:#64748b; width:100%;">Presets:</span>
              <button type="button" class="desmos-preset-btn" data-eq="y = x^2" style="padding:3px 6px; border-radius:4px; background:rgba(255,255,255,0.06); border:none; color:#cbd5e1; font-size:10.5px; cursor:pointer;">x²</button>
              <button type="button" class="desmos-preset-btn" data-eq="y = sin(x)" style="padding:3px 6px; border-radius:4px; background:rgba(255,255,255,0.06); border:none; color:#cbd5e1; font-size:10.5px; cursor:pointer;">sin(x)</button>
              <button type="button" class="desmos-preset-btn" data-eq="y = cos(x)" style="padding:3px 6px; border-radius:4px; background:rgba(255,255,255,0.06); border:none; color:#cbd5e1; font-size:10.5px; cursor:pointer;">cos(x)</button>
              <button type="button" class="desmos-preset-btn" data-eq="y = 2*x + 1" style="padding:3px 6px; border-radius:4px; background:rgba(255,255,255,0.06); border:none; color:#cbd5e1; font-size:10.5px; cursor:pointer;">2x+1</button>
              <button type="button" class="desmos-preset-btn" data-eq="y = abs(x)" style="padding:3px 6px; border-radius:4px; background:rgba(255,255,255,0.06); border:none; color:#cbd5e1; font-size:10.5px; cursor:pointer;">|x|</button>
              <button type="button" class="desmos-preset-btn" data-eq="y = 1/x" style="padding:3px 6px; border-radius:4px; background:rgba(255,255,255,0.06); border:none; color:#cbd5e1; font-size:10.5px; cursor:pointer;">1/x</button>
            </div>
          </div>

          <!-- Right Canvas Graph View -->
          <div style="flex:1; position:relative; background:#020617; overflow:hidden; display:flex; flex-direction:column;">
            <!-- Floating Graph Control Toolbar (Zoom & Reset Pan) -->
            <div style="position:absolute; top:10px; right:10px; z-index:10; display:flex; flex-direction:column; gap:4px; background:rgba(15,23,42,0.85); border:1px solid rgba(255,255,255,0.1); border-radius:8px; padding:4px;">
              <button type="button" id="desmosZoomInBtn" style="width:28px; height:28px; background:transparent; border:none; color:#f8fafc; font-size:16px; font-weight:700; cursor:pointer; display:flex; align-items:center; justify-content:center;" title="Zoom In">+</button>
              <button type="button" id="desmosZoomOutBtn" style="width:28px; height:28px; background:transparent; border:none; color:#f8fafc; font-size:16px; font-weight:700; cursor:pointer; display:flex; align-items:center; justify-content:center;" title="Zoom Out">-</button>
              <button type="button" id="desmosResetPanBtn" style="width:28px; height:28px; background:transparent; border:none; color:#94a3b8; font-size:11px; font-weight:700; cursor:pointer; display:flex; align-items:center; justify-content:center;" title="Reset Origin">⌂</button>
            </div>

            <canvas id="graphCanvasView" style="width:100%; height:100%; display:block; cursor:crosshair;"></canvas>
          </div>
        </div>

        <!-- Desmos On-Screen Math Keypad (inside Graph Widget) -->
        <div id="desmosMathKeypadDrawer" class="desmos-math-keypad hidden" style="background:rgba(15,23,42,0.97); border-top:1px solid rgba(56,189,248,0.2); padding:8px 10px;">
          <div class="desmos-key-row">
            <button type="button" class="desmos-key-btn fn-key" data-insert="x">x</button>
            <button type="button" class="desmos-key-btn fn-key" data-insert="y">y</button>
            <button type="button" class="desmos-key-btn fn-key" data-insert="^2">x²</button>
            <button type="button" class="desmos-key-btn fn-key" data-insert="^">aᵇ</button>
            <button type="button" class="desmos-key-btn fn-key" data-insert="sqrt(">√x</button>
            <button type="button" class="desmos-key-btn fn-key" data-insert="abs(">|x|</button>
            <button type="button" class="desmos-key-btn fn-key" data-insert="sin(">sin</button>
            <button type="button" class="desmos-key-btn fn-key" data-insert="cos(">cos</button>
            <button type="button" class="desmos-key-btn fn-key" data-insert="tan(">tan</button>
            <button type="button" class="desmos-key-btn fn-key" data-insert="Math.PI">π</button>
          </div>
          <div class="desmos-key-row">
            <button type="button" class="desmos-key-btn num-key" data-insert="7">7</button>
            <button type="button" class="desmos-key-btn num-key" data-insert="8">8</button>
            <button type="button" class="desmos-key-btn num-key" data-insert="9">9</button>
            <button type="button" class="desmos-key-btn op-key" data-insert="/">÷</button>
            <button type="button" class="desmos-key-btn op-key" data-insert="(">(</button>
            <button type="button" class="desmos-key-btn op-key" data-insert=")">)</button>
            <button type="button" class="desmos-key-btn op-key" data-insert="<">&lt;</button>
            <button type="button" class="desmos-key-btn op-key" data-insert=">">&gt;</button>
            <button type="button" class="desmos-key-btn op-key" data-insert="<=">&le;</button>
            <button type="button" class="desmos-key-btn op-key" data-insert=">=">&ge;</button>
          </div>
          <div class="desmos-key-row">
            <button type="button" class="desmos-key-btn num-key" data-insert="4">4</button>
            <button type="button" class="desmos-key-btn num-key" data-insert="5">5</button>
            <button type="button" class="desmos-key-btn num-key" data-insert="6">6</button>
            <button type="button" class="desmos-key-btn op-key" data-insert="*">×</button>
            <button type="button" class="desmos-key-btn op-key" data-insert="-">-</button>
            <button type="button" class="desmos-key-btn op-key" data-insert="+">+</button>
            <button type="button" class="desmos-key-btn op-key" data-insert="=">=</button>
            <button type="button" class="desmos-key-btn op-key" data-insert=",">,</button>
            <button type="button" class="desmos-key-btn fn-key" data-insert="Math.E">e</button>
            <button type="button" class="desmos-key-btn fn-key" data-insert="log(">log</button>
          </div>
          <div class="desmos-key-row">
            <button type="button" class="desmos-key-btn num-key" data-insert="1">1</button>
            <button type="button" class="desmos-key-btn num-key" data-insert="2">2</button>
            <button type="button" class="desmos-key-btn num-key" data-insert="3">3</button>
            <button type="button" class="desmos-key-btn num-key" data-insert="0">0</button>
            <button type="button" class="desmos-key-btn num-key" data-insert=".">.</button>
            <button type="button" class="desmos-key-btn ctrl-key" id="desmosKeypadBack" title="Backspace">⌫</button>
            <button type="button" class="desmos-key-btn ctrl-key" id="desmosKeypadClear" title="Clear line">C</button>
          </div>
        </div>
      `;

    widgetLayer.appendChild(graphPlotterWidget);
    makeDraggable(
      graphPlotterWidget,
      graphPlotterWidget.querySelector(".widget-head"),
    );

    // Bind buttons
    const closeBtn = graphPlotterWidget.querySelector("#graphCloseWin");
    const minBtn = graphPlotterWidget.querySelector("#graphMinWin");
    const pinBtn = graphPlotterWidget.querySelector("#graphPinBtn");
    const addExpBtn = graphPlotterWidget.querySelector("#addExpressionBtn");
    const canvas = graphPlotterWidget.querySelector("#graphCanvasView");

    closeBtn.onclick = () => {
      graphPlotterWidget.style.display = "none";
    };
    minBtn.onclick = () => {
      graphPlotterWidget.style.display = "none";
    };

    addExpBtn.onclick = () => {
      const color =
        DESMOS_COLORS[desmosExpressions.length % DESMOS_COLORS.length];
      desmosExpressions.push({
        id: desmosNextId++,
        eq: "y = x",
        color,
        visible: true,
      });
      renderDesmosExpressionList();
      renderDesmosGraph();
    };

    pinBtn.onclick = () => {
      if (canvas) {
        const dataUrl = canvas.toDataURL("image/png");
        addImageToCurrentSlide(dataUrl);
        setStatus("Desmos Math Graph inserted to slide!");
      }
    };

    graphPlotterWidget.querySelector("#desmosZoomInBtn").onclick = () => {
      graphZoom *= 1.25;
      renderDesmosGraph();
    };
    graphPlotterWidget.querySelector("#desmosZoomOutBtn").onclick = () => {
      graphZoom /= 1.25;
      renderDesmosGraph();
    };
    graphPlotterWidget.querySelector("#desmosResetPanBtn").onclick = () => {
      graphPanX = 0;
      graphPanY = 0;
      graphZoom = 1.0;
      renderDesmosGraph();
    };

    // Canvas Interactive Pan & Hover
    let isDraggingGraph = false;
    let lastMouseX = 0,
      lastMouseY = 0;

    canvas.onmousedown = (e) => {
      isDraggingGraph = true;
      lastMouseX = e.clientX;
      lastMouseY = e.clientY;
    };

    window.addEventListener("mousemove", (e) => {
      if (
        isDraggingGraph &&
        graphPlotterWidget &&
        graphPlotterWidget.style.display !== "none"
      ) {
        const dx = e.clientX - lastMouseX;
        const dy = e.clientY - lastMouseY;
        lastMouseX = e.clientX;
        lastMouseY = e.clientY;
        graphPanX += dx;
        graphPanY += dy;
        renderDesmosGraph();
      }
    });

    window.addEventListener("mouseup", () => {
      isDraggingGraph = false;
    });

    canvas.addEventListener(
      "wheel",
      (e) => {
        e.preventDefault();
        e.stopPropagation();
        const factor = e.deltaY < 0 ? 1.12 : 1 / 1.12;
        // Zoom towards mouse position for smooth feel
        const rect = canvas.getBoundingClientRect();
        const mx = e.clientX - rect.left;
        const my = e.clientY - rect.top;
        const w = rect.width || 560;
        const h = rect.height || 500;
        const cx = w / 2 + graphPanX;
        const cy = h / 2 + graphPanY;
        // Adjust pan so zoom centers on mouse
        graphPanX = mx - (mx - graphPanX - w / 2) * factor - w / 2;
        graphPanY = my - (my - graphPanY - h / 2) * factor - h / 2;
        graphZoom *= factor;
        renderDesmosGraph();
      },
      { passive: false },
    );

    canvas.onmousemove = (e) => {
      const rect = canvas.getBoundingClientRect();
      const mx = e.clientX - rect.left;
      const my = e.clientY - rect.top;
      graphHoverPoint = { mx, my };
      renderDesmosGraph();
    };

    canvas.onmouseleave = () => {
      graphHoverPoint = null;
      renderDesmosGraph();
    };

    graphPlotterWidget.querySelectorAll(".desmos-preset-btn").forEach((btn) => {
      btn.onclick = () => {
        desmosExpressions[0].eq = btn.dataset.eq;
        renderDesmosExpressionList();
        renderDesmosGraph();
      };
    });

    // Track focused input
    const trackActiveInput = () => {
      const inputs = graphPlotterWidget.querySelectorAll(".desmos-eq-input");
      inputs.forEach((inp) => {
        inp.onfocus = () => {
          activeDesmosInput = inp;
        };
      });
      if (!activeDesmosInput && inputs.length > 0)
        activeDesmosInput = inputs[0];
    };

    const toggleKeypadBtn = graphPlotterWidget.querySelector(
      "#toggleDesmosKeypadBtn",
    );
    const keypadDrawer = graphPlotterWidget.querySelector(
      "#desmosMathKeypadDrawer",
    );

    if (toggleKeypadBtn && keypadDrawer) {
      toggleKeypadBtn.onclick = () => {
        keypadDrawer.classList.toggle("hidden");
      };
    }

    // Keypad key clicks
    const getTargetInput = () => {
      if (activeDesmosInput && graphPlotterWidget.contains(activeDesmosInput))
        return activeDesmosInput;
      const firstInput = graphPlotterWidget.querySelector(".desmos-eq-input");
      activeDesmosInput = firstInput;
      return firstInput;
    };

    if (keypadDrawer)
      keypadDrawer.querySelectorAll("[data-insert]").forEach((btn) => {
        btn.onclick = () => {
          const inp = getTargetInput();
          if (!inp) return;
          const val = btn.dataset.insert;
          const start = inp.selectionStart ?? inp.value.length;
          const end = inp.selectionEnd ?? start;
          const curVal = inp.value;

          inp.value = curVal.slice(0, start) + val + curVal.slice(end);
          inp.selectionStart = inp.selectionEnd = start + val.length;
          inp.focus();

          inp.dispatchEvent(new Event("input"));
        };
      });

    const backBtn = keypadDrawer?.querySelector("#desmosKeypadBack");
    if (backBtn) {
      backBtn.onclick = () => {
        const inp = getTargetInput();
        if (!inp) return;
        const start = inp.selectionStart ?? inp.value.length;
        const end = inp.selectionEnd ?? start;
        const curVal = inp.value;

        if (start > 0 || start !== end) {
          const deleteStart = start === end ? start - 1 : start;
          inp.value = curVal.slice(0, deleteStart) + curVal.slice(end);
          inp.selectionStart = inp.selectionEnd = deleteStart;
          inp.focus();
          inp.dispatchEvent(new Event("input"));
        }
      };
    }

    const clearBtn = keypadDrawer?.querySelector("#desmosKeypadClear");
    if (clearBtn) {
      clearBtn.onclick = () => {
        const inp = getTargetInput();
        if (!inp) return;
        inp.value = "y = ";
        inp.focus();
        inp.dispatchEvent(new Event("input"));
      };
    }

    renderDesmosExpressionList();
    refreshIcons();
    renderDesmosGraph();
  }

  function renderDesmosExpressionList() {
    if (!graphPlotterWidget) return;
    const listEl = graphPlotterWidget.querySelector("#desmosExpressionList");
    if (!listEl) return;

    listEl.innerHTML = desmosExpressions
      .map(
        (exp, idx) => `
        <div style="display:flex; align-items:center; gap:6px; background:rgba(255,255,255,0.05); padding:6px; border-radius:8px; border:1px solid rgba(255,255,255,0.08);">
          <span style="width:12px; height:12px; border-radius:50%; background:${exp.color}; display:inline-block; flex-shrink:0; cursor:pointer;" class="desmos-color-toggle" data-id="${exp.id}" title="Toggle curve color"></span>
          <input type="text" class="desmos-eq-input" data-id="${exp.id}" value="${escapeHtml(exp.eq)}" style="flex:1; height:30px; padding:0 8px; border-radius:6px; border:1px solid rgba(255,255,255,0.15); background:rgba(0,0,0,0.2); color:#fff; font-size:12px; font-weight:600; outline:none;" />
          <button type="button" class="desmos-del-btn" data-id="${exp.id}" style="background:transparent; border:none; color:#64748b; font-size:14px; cursor:pointer; padding:2px 4px;" title="Delete expression">&times;</button>
        </div>
      `,
      )
      .join("");

    listEl.querySelectorAll(".desmos-eq-input").forEach((input) => {
      const updateEq = () => {
        activeDesmosInput = input;
        const id = parseInt(input.dataset.id, 10);
        const item = desmosExpressions.find((e) => e.id === id);
        if (item) {
          item.eq = input.value;
          renderDesmosGraph();
        }
      };
      input.onfocus = () => {
        activeDesmosInput = input;
      };
      input.onclick = () => {
        activeDesmosInput = input;
      };
      input.oninput = updateEq;
    });

    listEl.querySelectorAll(".desmos-del-btn").forEach((btn) => {
      btn.onclick = () => {
        if (desmosExpressions.length <= 1) return;
        const id = parseInt(btn.dataset.id, 10);
        desmosExpressions = desmosExpressions.filter((e) => e.id !== id);
        renderDesmosExpressionList();
        renderDesmosGraph();
      };
    });
  }

  let _graphRafPending = false;
  function renderDesmosGraph() {
    if (!graphPlotterWidget) return;
    if (_graphRafPending) return;
    _graphRafPending = true;
    requestAnimationFrame(() => {
      _graphRafPending = false;
      _renderDesmosGraphImmediate();
    });
  }
  function _renderDesmosGraphImmediate() {
    if (!graphPlotterWidget) return;
    const canvas = graphPlotterWidget.querySelector("#graphCanvasView");
    if (!canvas) return;

    const rect = canvas.getBoundingClientRect();
    const w = Math.floor(rect.width || 560);
    const h = Math.floor(rect.height || 500);
    canvas.width = w;
    canvas.height = h;

    const ctx = canvas.getContext("2d");
    ctx.clearRect(0, 0, w, h);

    // Desmos Dark Theme Background
    ctx.fillStyle = "#090d16";
    ctx.fillRect(0, 0, w, h);

    // Clamp Zoom & Origin Panning safely
    graphZoom = Math.max(0.05, Math.min(50.0, graphZoom));

    const cx = w / 2 + graphPanX;
    const cy = h / 2 + graphPanY;
    const scaleX = (w / 16) * graphZoom;
    const scaleY = (h / 12) * graphZoom;

    // Safe Grid Step - auto-scale grid divisions to prevent clutter/gaps at any zoom
    let gridDiv = 1;
    const rawStep = scaleX;
    if (rawStep < 15) gridDiv = Math.pow(2, Math.ceil(Math.log2(15 / rawStep)));
    else if (rawStep > 120)
      gridDiv = 1 / Math.pow(2, Math.floor(Math.log2(rawStep / 60)));
    const gridStepX = Math.max(10, scaleX * gridDiv);
    const gridStepY = Math.max(10, scaleY * gridDiv);

    // Draw Gridlines
    ctx.strokeStyle = "rgba(56, 189, 248, 0.1)";
    ctx.lineWidth = 1;

    let startX = ((cx % gridStepX) + gridStepX) % gridStepX;
    for (let x = startX; x < w; x += gridStepX) {
      ctx.beginPath();
      ctx.moveTo(x, 0);
      ctx.lineTo(x, h);
      ctx.stroke();
    }
    let startY = ((cy % gridStepY) + gridStepY) % gridStepY;
    for (let y = startY; y < h; y += gridStepY) {
      ctx.beginPath();
      ctx.moveTo(0, y);
      ctx.lineTo(w, y);
      ctx.stroke();
    }

    // Draw X and Y Axes (Crisp Desmos Axes)
    ctx.strokeStyle = "#94a3b8";
    ctx.lineWidth = 2;

    // X Axis
    if (cy >= 0 && cy <= h) {
      ctx.beginPath();
      ctx.moveTo(0, cy);
      ctx.lineTo(w, cy);
      ctx.stroke();
    }
    // Y Axis
    if (cx >= 0 && cx <= w) {
      ctx.beginPath();
      ctx.moveTo(cx, 0);
      ctx.lineTo(cx, h);
      ctx.stroke();
    }

    // Axis Ticks & Labels
    ctx.fillStyle = "#cbd5e1";
    ctx.font = "600 11px sans-serif";
    ctx.textAlign = "center";
    ctx.textBaseline = "top";

    const xMinUnit = Math.floor(-cx / scaleX);
    const xMaxUnit = Math.ceil((w - cx) / scaleX);
    const step =
      graphZoom < 0.2
        ? 10
        : graphZoom < 0.5
          ? 5
          : graphZoom > 5
            ? 0.5
            : graphZoom > 2.5
              ? 1
              : 2;

    for (let i = xMinUnit; i <= xMaxUnit; i += step) {
      if (i === 0) continue;
      const px = cx + i * scaleX;
      if (px >= 0 && px <= w && cy >= 0 && cy <= h) {
        ctx.beginPath();
        ctx.moveTo(px, cy - 4);
        ctx.lineTo(px, cy + 4);
        ctx.stroke();
        ctx.fillText(i, px, cy + 6);
      }
    }

    ctx.textAlign = "right";
    ctx.textBaseline = "middle";
    const yMinUnit = Math.floor((cy - h) / scaleY);
    const yMaxUnit = Math.ceil(cy / scaleY);

    for (let j = yMinUnit; j <= yMaxUnit; j += step) {
      if (j === 0) continue;
      const py = cy - j * scaleY;
      if (py >= 0 && py <= h && cx >= 0 && cx <= w) {
        ctx.beginPath();
        ctx.moveTo(cx - 4, py);
        ctx.lineTo(cx + 4, py);
        ctx.stroke();
        ctx.fillText(j, cx - 8, py);
      }
    }

    // Plot All Active Desmos Expressions safely
    desmosExpressions.forEach((exp) => {
      if (!exp.visible || !exp.eq) return;

      const compileEquation = () => {
        let eq = exp.eq.replace(/^y\s*=\s*/i, "").trim();
        eq = eq.replace(/\^/g, "**");
        // Replace math functions using word boundaries to prevent partial matches
        eq = eq.replace(/\bsqrt\b/g, "Math.sqrt");
        eq = eq.replace(/\babs\b/g, "Math.abs");
        eq = eq.replace(/\bsin\b/g, "Math.sin");
        eq = eq.replace(/\bcos\b/g, "Math.cos");
        eq = eq.replace(/\btan\b/g, "Math.tan");
        eq = eq.replace(/\bln\b/g, "Math.log");
        eq = eq.replace(/\blog\b/g, "Math.log10");
        eq = eq.replace(/\bexp\b/g, "Math.exp");
        eq = eq.replace(/\bceil\b/g, "Math.ceil");
        eq = eq.replace(/\bfloor\b/g, "Math.floor");
        // Handle constants
        eq = eq.replace(/\bpi\b/gi, "Math.PI");
        eq = eq.replace(/(?<![a-zA-Z])e(?![a-zA-Z])/g, "Math.E");

        // Allow only math: numbers, x, known Math.* calls, operators, parens.
        const stripped = eq.replace(
          /Math\.(sqrt|abs|sin|cos|tan|log10|log|exp|ceil|floor|PI|E)/g,
          "",
        );
        if (/[^0-9x\s+\-*/().,%]/.test(stripped) || stripped.includes("Math")) {
          return null;
        }
        try {
          const fn = new Function("x", `"use strict"; return (${eq});`);
          fn(1); // validate runs
          return fn;
        } catch (e) {
          return null;
        }
      };

      const compiled = compileEquation();
      if (!compiled) return;
      const evalFn = (x) => {
        try {
          const y = compiled(x);
          return typeof y === "number" ? y : null;
        } catch (e) {
          return null;
        }
      };

      ctx.save();
      ctx.strokeStyle = exp.color;
      ctx.lineWidth = 2.5;
      ctx.beginPath();

      let started = false;
      let prevYVal = null;

      for (let px = 0; px <= w; px += 1) {
        const xVal = (px - cx) / scaleX;
        const yVal = evalFn(xVal);

        if (yVal === null || !Number.isFinite(yVal) || Math.abs(yVal) > 1e6) {
          started = false;
          prevYVal = null;
          continue;
        }

        // Discontinuity check for vertical asymptotes (e.g. 1/x or tan x)
        if (prevYVal !== null && Math.abs(yVal - prevYVal) > 100 / graphZoom) {
          started = false;
        }
        prevYVal = yVal;

        const py = cy - yVal * scaleY;
        const clampedPy = Math.max(-200, Math.min(h + 200, py));

        if (!started) {
          ctx.moveTo(px, clampedPy);
          started = true;
        } else {
          ctx.lineTo(px, clampedPy);
        }
      }
      ctx.stroke();
      ctx.restore();

      // Hover Inspection Tooltip on Curve
      if (graphHoverPoint) {
        const mouseXVal = (graphHoverPoint.mx - cx) / scaleX;
        const mouseYVal = evalFn(mouseXVal);

        if (mouseYVal !== null && Number.isFinite(mouseYVal)) {
          const pointPy = cy - mouseYVal * scaleY;

          if (Math.abs(graphHoverPoint.my - pointPy) < 25) {
            ctx.save();
            ctx.fillStyle = exp.color;
            ctx.beginPath();
            ctx.arc(graphHoverPoint.mx, pointPy, 5, 0, Math.PI * 2);
            ctx.fill();

            // Tooltip Box
            const tooltipText = `(${mouseXVal.toFixed(2)}, ${mouseYVal.toFixed(2)})`;
            ctx.font = "bold 11px sans-serif";
            const tw = ctx.measureText(tooltipText).width;

            ctx.fillStyle = "rgba(15, 23, 42, 0.9)";
            ctx.strokeStyle = exp.color;
            ctx.lineWidth = 1;
            ctx.fillRect(graphHoverPoint.mx + 8, pointPy - 24, tw + 12, 20);
            ctx.strokeRect(graphHoverPoint.mx + 8, pointPy - 24, tw + 12, 20);

            ctx.fillStyle = "#fff";
            ctx.textAlign = "left";
            ctx.textBaseline = "middle";
            ctx.fillText(tooltipText, graphHoverPoint.mx + 14, pointPy - 14);
            ctx.restore();
          }
        }
      }
    });
  }

  function openUtilityTool(tool) {
    const tools = {
      calculator: openCalculator,
      protractor: openProtractor,
      ruler: openRuler,
      compass: openCompass,
      setsquare: openSetSquare,
      timer: openTimer,
      attendance: openAttendance,
      wheel: openWheel,
      spotlight: openSpotlight,
      curtain: openCurtain,
      notes: openNotes,
      qr: openQr,
      dice: openDice,
      grid: openGrid,
      magnifier: openMagnifier,
      graph: openGraphPlotter,
      browser: openWebBrowser,
      text: openTextTool,
    };
    tools[tool]?.();
  }

  const TOOL_POPOVER_LABELS = {
    drawPopover: "Pen",
    laserPopover: "Laser Pointer",
    eraserPopover: "Eraser",
    shapePopover: "Shapes & Lines",
    linePopover: "Lines",
  };

  // Move a tool popover out of any transformed ancestor (so fixed viewport
  // positioning is exact) and give it a header bar with the tool name + a
  // close button, matching the reference smart-board brush menu.
  function ensureToolPopoverChrome(popover) {
    if (!popover) return;
    if (popover.parentElement !== document.body)
      document.body.appendChild(popover);
    // The Paintbrush studio popover ships with its own .pb-header, so it
    // must not receive a second generated header bar.
    if (
      popover.querySelector(
        ":scope > .tool-popover-header, :scope > .pb-header",
      )
    )
      return;
    const label = TOOL_POPOVER_LABELS[popover.id] || "Tool";
    const header = document.createElement("div");
    header.className = "tool-popover-header";
    const title = document.createElement("span");
    title.className = "tool-popover-title";
    title.textContent = label;
    const close = document.createElement("button");
    close.type = "button";
    close.className = "tool-popover-close";
    close.setAttribute("aria-label", "Close");
    close.textContent = "\u2715";
    close.addEventListener("click", (e) => {
      e.stopPropagation();
      popover.classList.add("hidden");
    });
    header.appendChild(title);
    header.appendChild(close);
    popover.insertBefore(header, popover.firstChild);
  }

  // Anchor a tool popover directly above its toolbar button, horizontally
  // centered, with the pointer arrow aimed at the button. Flips below when
  // there isn't room above.
  function positionToolPopover(popover, anchorBtn) {
    if (!popover || !anchorBtn) return;
    ensureToolPopoverChrome(popover);
    popover._anchor = anchorBtn;
    const rect = anchorBtn.getBoundingClientRect();
    const pw =
      popover.offsetWidth ||
      (popover.id === "drawPopover"
        ? Math.min(528, Math.max(260, window.innerWidth - 20))
        : 320);
    const ph = popover.offsetHeight || 220;
    const gap = 14;
    const anchorCenterX = rect.left + rect.width / 2;
    let left = anchorCenterX - pw / 2;
    left = Math.max(8, Math.min(left, window.innerWidth - pw - 8));
    let top = rect.top - ph - gap;
    popover.classList.remove("below");
    if (top < 8) {
      top = rect.bottom + gap;
      popover.classList.add("below");
    }
    top = Math.max(8, Math.min(top, window.innerHeight - ph - 8));
    popover.style.left = Math.round(left) + "px";
    popover.style.top = Math.round(top) + "px";
    const arrowX = Math.max(
      22,
      Math.min(Math.max(22, pw - 22), Math.round(anchorCenterX - left)),
    );
    popover.style.setProperty("--arrow-x", arrowX + "px");
  }

  function bindSmartToolButton(btnId, actionFn, popoverId, toolName) {
    const btn = document.getElementById(btnId);
    if (!btn) return;
    btn.onclick = () => {
      actionFn();
      if (!popoverId) {
        closePopovers();
        setStatus(`${toolName} activated`);
        return;
      }
      const popover = document.getElementById(popoverId);
      if (!popover) {
        setStatus(`${toolName} activated`);
        return;
      }
      // Single click toggles: re-clicking the active tool closes its popover;
      // clicking a different tool closes the others first (only one open).
      const wasOpen = !popover.classList.contains("hidden");
      closePopovers();
      if (wasOpen) {
        setStatus(`${toolName} activated`);
        return;
      }
      popover.classList.remove("hidden");
      positionToolPopover(popover, btn);
      setStatus(`${toolName} settings opened`);
    };
  }

  bindSmartToolButton(
    "penBtn",
    () => {
      if (currentTool === "select" || currentTool === "emoji" || activeDrawTool === "emoji") {
        setActiveDrawTool("pen");
      } else if (currentTool !== "laser") {
        setActiveDrawTool(activeDrawTool || "pen");
      }
      syncDrawControls();
    },
    "drawPopover",
    "Studio",
  );
  bindSmartToolButton(
    "laserBtn",
    () => {
      setActiveTool("laser");
      syncDrawControls();
    },
    "drawPopover",
    "Laser",
  );

  const laserColorPickerEl = document.getElementById("laserColorPicker");
  if (laserColorPickerEl) {
    laserColorPickerEl.oninput = (e) => {
      laserColor = e.target.value;
      syncDrawControls();
    };
  }
  const laserSizeSliderEl = document.getElementById("laserSizeSlider");
  if (laserSizeSliderEl) {
    laserSizeSliderEl.oninput = (e) => {
      laserSize = parseInt(e.target.value, 10);
      syncDrawControls();
    };
  }
  const laserTimeSliderEl = document.getElementById("laserTimeSlider");
  if (laserTimeSliderEl) {
    laserTimeSliderEl.oninput = (e) => {
      laserTime = parseInt(e.target.value, 10);
      const txt = document.getElementById("drawLaserTimeValueText");
      if (txt) txt.textContent = laserTime + "ms";
      updateSliderProgress(e.target);
    };
    laserTimeSliderEl.onchange = (e) => {
      updateSliderProgress(e.target);
    };
  }

  bindSmartToolButton(
    "eraserBtn",
    () => {
      setActiveTool("eraser");
      updateAllDrawSliders();
    },
    "eraserPopover",
    "Eraser",
  );
  bindSmartToolButton(
    "selectBtn",
    () => setActiveTool("select"),
    null,
    "Select",
  );
  bindSmartToolButton(
    "shapesBtn",
    () => {
      setActiveTool("shape");
      updateAllDrawSliders();
    },
    "shapePopover",
    "Shape",
  );

  // Keep an open tool popover glued to its button across viewport changes.
  window.addEventListener("resize", () => {
    Object.keys(TOOL_POPOVER_LABELS).forEach((id) => {
      const popover = document.getElementById(id);
      if (popover && !popover.classList.contains("hidden") && popover._anchor) {
        positionToolPopover(popover, popover._anchor);
      }
    });
  });

  // Extra safety: toolbar clicks always restore pointer events on drawCanvas
  document
    .querySelectorAll(
      ".bottom-toolbar .tool-icon-btn, .toolbar-section .tool-icon-btn",
    )
    .forEach((btn) => {
      btn.addEventListener(
        "pointerdown",
        () => {
          drawCanvas.style.pointerEvents = "auto";
        },
        { passive: true },
      );
    });

  // Brush + mode tab + colour picking use event delegation: the studio tray tiles,
  // mode tabs and colour-ring button are (re)built at runtime.
  function handleDrawStudioClick(e) {
    const customPickerTrigger = e.target.closest("#drawCustomPickerBtn, #drawLiveColorSwatch");
    if (customPickerTrigger) {
      e.stopPropagation();
      openDrawCustomColorPicker(e);
      return;
    }
    const ringBtn = e.target.closest("[data-open-color-ring]");
    if (ringBtn) {
      e.stopPropagation();
      toggleDrawColorRing(ringBtn);
      return;
    }
    const modeTab = e.target.closest("[data-draw-tab]");
    if (modeTab) {
      e.stopPropagation();
      const tab = modeTab.dataset.drawTab;
      if (tab === "laser") {
        _preferHighlighterDockIcon = false;
        setActiveTool("laser");
      } else if (tab === "highlighter") {
        _preferHighlighterDockIcon = true;
        setActiveDrawTool("highlighter");
        if (drawToolSettings.highlighter) drawToolSettings.highlighter.brush = "marker";
      } else if (tab === "emoji") {
        _preferHighlighterDockIcon = false;
        setActiveDrawTool("emoji");
      } else {
        _preferHighlighterDockIcon = false;
        setActiveDrawTool("pen");
        if (drawToolSettings.pen && !drawToolSettings.pen.brush) {
          drawToolSettings.pen.brush = "round";
        }
      }
      syncDrawControls();
      return;
    }
    const brushBtn = e.target.closest("[data-brush]");
    if (brushBtn) {
      e.stopPropagation();
      const brush = brushBtn.dataset.brush;
      _preferHighlighterDockIcon = false;
      if (brush === "laser") {
        setActiveTool("laser");
        syncDrawControls();
        return;
      }
      const tool = DRAW_TRAY_TOOLS[brush] || "pen";
      setActiveDrawTool(tool);
      if (!drawToolSettings[activeDrawTool]) {
        drawToolSettings[activeDrawTool] = { ...defaultDrawToolSettings.pen };
      }
      drawToolSettings[activeDrawTool].brush = brush === "pen" ? "round" : brush;
      syncDrawControls();
      return;
    }
    const tile = e.target.closest("[data-quick-color]");
    if (tile) {
      e.stopPropagation();
      const color = tile.dataset.quickColor;
      if (currentTool === "laser") {
        laserColor = color;
        syncDrawControls();
        return;
      }
      if (!drawToolSettings[activeDrawTool]) {
        drawToolSettings[activeDrawTool] = { ...defaultDrawToolSettings.pen };
      }
      drawToolSettings[activeDrawTool].color = color;
      syncDrawControls();
    }
  }

  document.addEventListener("click", handleDrawStudioClick);

  // The close ✕ button and outside click listeners for #drawPopover
  const closeDrawPopover = () => {
    closePopovers();
    const pop = document.getElementById("drawPopover");
    if (pop) pop.classList.add("hidden");
  };

  document.querySelectorAll(
    "#drawPopoverCloseBtn, #drawPopover .pb-close, #drawPopover .pb-close-btn, #drawPopover .popover-close, #drawPopover [data-popover-close]"
  ).forEach((btn) => {
    ["click", "pointerdown"].forEach((evtName) => {
      btn.addEventListener(evtName, (e) => {
        e.preventDefault();
        e.stopPropagation();
        closeDrawPopover();
      });
    });
  });

  const drawPopover = document.getElementById("drawPopover");
  if (drawPopover && !drawPopover._hasStopPropagationWired) {
    drawPopover._hasStopPropagationWired = true;
    drawPopover.addEventListener("pointerdown", (e) => e.stopPropagation());
    drawPopover.addEventListener("click", (e) => {
      handleDrawStudioClick(e);
      e.stopPropagation();
    });
  }

  // Ensure clicking outside #drawPopover closes it immediately
  document.addEventListener("pointerdown", (event) => {
    const drawPopover = document.getElementById("drawPopover");
    if (!drawPopover || drawPopover.classList.contains("hidden")) return;
    const target = event.target;
    if (!target) return;
    if (drawPopover.contains(target)) return;
    if (document.getElementById("penBtn")?.contains(target)) return;
    if (document.getElementById("laserBtn")?.contains(target)) return;
    if (document.getElementById("pbColorRing")?.contains(target)) return;
    closePopovers();
  });

  const drawPopoverLassoBtn = document.getElementById("drawPopoverLassoBtn");
  if (drawPopoverLassoBtn) {
    drawPopoverLassoBtn.addEventListener("click", (e) => {
      e.stopPropagation();
      if (currentTool === "select") {
        setActiveTool(activeDrawTool || "pen");
      } else {
        setActiveTool("select");
      }
      updateToolButtons();
    });
  }

  const sizeSliderInput = document.getElementById("sizeSlider");
  if (sizeSliderInput) {
    sizeSliderInput.oninput = (e) => {
      const val = Number(e.target.value);
      if (currentTool === "laser") {
        laserSize = val;
        const txt = document.getElementById("drawSizeValueText");
        if (txt) txt.textContent = val + "px";
        const alt = document.getElementById("laserSizeSlider");
        if (alt) alt.value = val;
        refreshDrawSizePreview();
      } else {
        if (!drawToolSettings[activeDrawTool]) {
          drawToolSettings[activeDrawTool] = { ...defaultDrawToolSettings.pen };
        }
        drawToolSettings[activeDrawTool].size = val;
        currentSize = val;
        const txt = document.getElementById("drawSizeValueText");
        if (txt) txt.textContent = val + "px";
        refreshDrawSizePreview();
      }
      updateSliderProgress(e.target);
    };
    sizeSliderInput.onchange = (e) => {
      updateSliderProgress(e.target);
    };
  }

  const opacitySliderInput = document.getElementById("opacitySlider");
  if (opacitySliderInput) {
    opacitySliderInput.oninput = (e) => {
      const val = Number(e.target.value) / 100;
      if (!drawToolSettings[activeDrawTool]) {
        drawToolSettings[activeDrawTool] = { ...defaultDrawToolSettings.pen };
      }
      drawToolSettings[activeDrawTool].opacity = val;
      currentOpacity = val;
      const txt = document.getElementById("drawOpacityValueText");
      if (txt) txt.textContent = Math.round(val * 100) + "%";
      refreshDrawSizePreview();
      updateSliderProgress(e.target);
    };
    opacitySliderInput.onchange = (e) => {
      updateSliderProgress(e.target);
    };
  }

  // Bind live progress fill updates for all sleek pill sliders in draw, shape, and eraser popovers
  document
    .querySelectorAll(
      '#sizeSlider, #opacitySlider, #laserTimeSlider, #shapeSizeSlider, #shapeOpacitySlider, #eraserSizeSlider, .pb-slider, .tool-popover input[type="range"]',
    )
    .forEach((slider) => {
      slider.addEventListener("input", (e) => updateSliderProgress(e.target));
      slider.addEventListener("change", (e) => updateSliderProgress(e.target));
      updateSliderProgress(slider);
    });

  // Wire custom color picker elements reliably
  setupCustomColorPickerInteractions();

  // NOTE: the bottom toolbar (.bottom-docks .glass-pill) is intentionally
  // NOT made draggable. It must remain fixed and stable at all times, in
  // both normal and fullscreen mode (see resetBottomDockLayout below).

  // Make the side bar draggable, but lock its height so it doesn't stretch when bottom becomes auto
  const rightSidebarEl = document.getElementById("rightSidebar");
  const sidebarHead = document.querySelector(".sidebar-head");
  if (sidebarHead && rightSidebarEl) {
    sidebarHead.addEventListener(
      "pointerdown",
      () => {
        if (!rightSidebarEl.style.height) {
          rightSidebarEl.style.height =
            rightSidebarEl.getBoundingClientRect().height + "px";
        }
      },
      { once: true },
    );
    makeDraggable(rightSidebarEl, sidebarHead);
  }

  document.querySelectorAll("[data-shape-tab]").forEach((btn) => {
    btn.onclick = () => {
      document
        .querySelectorAll("[data-shape-tab]")
        .forEach((tab) => tab.classList.toggle("active", tab === btn));
      document
        .getElementById("shape2dPanel")
        .classList.toggle("active", btn.dataset.shapeTab === "2d");
      document
        .getElementById("shape3dPanel")
        .classList.toggle("active", btn.dataset.shapeTab === "3d");
    };
  });

  document.querySelectorAll("[data-shape]").forEach((btn) => {
    btn.onclick = () => {
      activeShapeType = btn.dataset.shape;
      document
        .querySelectorAll("[data-shape]")
        .forEach((item) => item.classList.toggle("active", item === btn));
      setActiveTool("shape");
    };
  });
  document.getElementById("shapeColorPicker").oninput = (e) => {
    shapeSettings.color = e.target.value;
    lineSettings.color = e.target.value;
    syncShapeControlToTempSelection(
      (object) => {
        object.strokeColor = e.target.value;
        object.color = e.target.value;
      },
      true,
      false,
    );
  };
  document.getElementById("shapeColorPicker").onchange = (e) => {
    shapeSettings.color = e.target.value;
    lineSettings.color = e.target.value;
    syncShapeControlToTempSelection(
      (object) => {
        object.strokeColor = e.target.value;
        object.color = e.target.value;
      },
      true,
      true,
    );
  };
  const shapeSizeSliderEl = document.getElementById("shapeSizeSlider");
  if (shapeSizeSliderEl) {
    shapeSizeSliderEl.oninput = (e) => {
      shapeSettings.size = Number(e.target.value);
      lineSettings.size = shapeSettings.size;
      syncShapeControlToTempSelection(
        (object) => setObjectStrokeWidthPx(object, shapeSettings.size),
        false,
        false,
      );
      updateSliderProgress(e.target);
    };
    shapeSizeSliderEl.onchange = (e) => {
      shapeSettings.size = Number(e.target.value);
      lineSettings.size = shapeSettings.size;
      syncShapeControlToTempSelection(
        (object) => setObjectStrokeWidthPx(object, shapeSettings.size),
        false,
        true,
      );
      updateSliderProgress(e.target);
    };
  }
  const shapeOpacityInput = document.getElementById("shapeOpacitySlider");
  if (shapeOpacityInput) {
    shapeOpacityInput.oninput = (e) => {
      shapeSettings.opacity = Number(e.target.value) / 100;
      lineSettings.opacity = shapeSettings.opacity;
      syncShapeControlToTempSelection(
        (object) => {
          object.opacity = Math.max(0.1, Math.min(1, shapeSettings.opacity));
        },
        true,
        false,
      );
      updateSliderProgress(e.target);
    };
    shapeOpacityInput.onchange = (e) => {
      shapeSettings.opacity = Number(e.target.value) / 100;
      lineSettings.opacity = shapeSettings.opacity;
      syncShapeControlToTempSelection(
        (object) => {
          object.opacity = Math.max(0.1, Math.min(1, shapeSettings.opacity));
        },
        true,
        true,
      );
      updateSliderProgress(e.target);
    };
  }

  // Wire the legacy Line color / stroke inputs into the same shared state so
  // moving those sliders also changes shapes (and vice-versa, since the
  // unified shape popover already writes back into lineSettings above).
  const lineColorInput = document.getElementById("lineColorPicker");
  if (lineColorInput) {
    lineColorInput.oninput = (e) => {
      lineSettings.color = e.target.value;
      if (lineColorInput.dataset.unifiedWithShape) {
        shapeSettings.color = e.target.value;
      }
      syncShapeControlToTempSelection(
        (object) => {
          object.strokeColor = e.target.value;
          object.color = e.target.value;
        },
        true,
        false,
      );
    };
    lineColorInput.onchange = (e) => {
      lineSettings.color = e.target.value;
      if (lineColorInput.dataset.unifiedWithShape) {
        shapeSettings.color = e.target.value;
      }
      syncShapeControlToTempSelection(
        (object) => {
          object.strokeColor = e.target.value;
          object.color = e.target.value;
        },
        true,
        true,
      );
    };
    lineColorInput.dataset.unifiedWithShape = "1";
  }
  const lineSizeInput = document.getElementById("lineSizeSlider");
  if (lineSizeInput) {
    lineSizeInput.oninput = (e) => {
      lineSettings.size = Number(e.target.value);
      if (lineSizeInput.dataset.unifiedWithShape) {
        shapeSettings.size = Number(e.target.value);
      }
      syncShapeControlToTempSelection(
        (object) => setObjectStrokeWidthPx(object, lineSettings.size),
        false,
        false,
      );
    };
    lineSizeInput.onchange = (e) => {
      lineSettings.size = Number(e.target.value);
      if (lineSizeInput.dataset.unifiedWithShape) {
        shapeSettings.size = Number(e.target.value);
      }
      syncShapeControlToTempSelection(
        (object) => setObjectStrokeWidthPx(object, lineSettings.size),
        false,
        true,
      );
    };
    lineSizeInput.dataset.unifiedWithShape = "1";
  }

  const eraserSizeSliderEl = document.getElementById("eraserSizeSlider");
  if (eraserSizeSliderEl) {
    eraserSizeSliderEl.oninput = (e) => {
      currentEraserSize = Number(e.target.value);
      setStatus(`Eraser size: ${currentEraserSize}px`);
      updateSliderProgress(e.target);
    };
    eraserSizeSliderEl.onchange = (e) => {
      updateSliderProgress(e.target);
    };
  }

  // Ensure all popover sliders have live progress fill on startup
  updateAllDrawSliders();

  document.getElementById("prevBtn").onclick = () => changePage(-1);
  document.getElementById("nextBtn").onclick = () => changePage(1);
  document.getElementById("removeAllSlidesBtn").onclick = () =>
    deleteAllSlides();

  async function applyZoomDelta(delta) {
    if (isZoomLocked || !currentItem()) return;
    const viewerRect = viewer.getBoundingClientRect();
    const midX = viewerRect.left + viewerRect.width / 2;
    const midY = viewerRect.top + viewerRect.height / 2;
    const targetEl = drawCanvas || stage;
    const rectBefore = targetEl.getBoundingClientRect();
    const fracX = rectBefore.width
      ? (midX - rectBefore.left) / rectBefore.width
      : 0.5;
    const fracY = rectBefore.height
      ? (midY - rectBefore.top) / rectBefore.height
      : 0.5;

    zoom = clampZoom(zoom + delta);
    await renderCurrentPage();

    const rectAfter = targetEl.getBoundingClientRect();
    const actualX = rectAfter.left + fracX * rectAfter.width;
    const actualY = rectAfter.top + fracY * rectAfter.height;
    viewer.scrollLeft += actualX - midX;
    viewer.scrollTop += actualY - midY;
    await saveClassSession({ silent: true, flushLocal: true });
  }

  if (document.getElementById("zoomInBtn"))
    document.getElementById("zoomInBtn").onclick = () => applyZoomDelta(0.15);

  if (document.getElementById("zoomOutBtn"))
    document.getElementById("zoomOutBtn").onclick = () => applyZoomDelta(-0.15);

  let lockedScrollLeft = 0;
  let lockedScrollTop = 0;

  viewer.addEventListener("scroll", () => {
    if (!isZoomLocked) return;
    if (viewer.scrollLeft !== lockedScrollLeft) {
      viewer.scrollLeft = lockedScrollLeft;
    }
    if (viewer.scrollTop !== lockedScrollTop) {
      viewer.scrollTop = lockedScrollTop;
    }
  });

  const zoomLockBtn = document.getElementById("zoomLockBtn");
  if (zoomLockBtn) {
    zoomLockBtn.onclick = () => {
      isZoomLocked = !isZoomLocked;
      if (isZoomLocked) {
        lockedScrollLeft = viewer.scrollLeft;
        lockedScrollTop = viewer.scrollTop;
        zoomLockBtn.classList.add("active");
        zoomLockBtn.setAttribute("aria-pressed", "true");
        zoomLockBtn.title = "Unlock Screen";
        viewer.classList.add("zoom-locked");
        viewer.scrollLeft = lockedScrollLeft;
        viewer.scrollTop = lockedScrollTop;
      } else {
        zoomLockBtn.classList.remove("active");
        zoomLockBtn.setAttribute("aria-pressed", "false");
        zoomLockBtn.title = "Lock Screen";
        viewer.classList.remove("zoom-locked");
      }
    };
  }

  if (document.getElementById("fitScreenBtn"))
    document.getElementById("fitScreenBtn").onclick = async () => {
      if (isZoomLocked) return;
      fitMode = "screen";
      zoom = 1;
      await renderCurrentPage();
      await saveClassSession({ silent: true, flushLocal: true });
    };

  if (document.getElementById("fitWidthBtn"))
    document.getElementById("fitWidthBtn").onclick = async () => {
      if (isZoomLocked) return;
      fitMode = "width";
      zoom = 1;
      await renderCurrentPage();
      await saveClassSession({ silent: true, flushLocal: true });
    };

  document.getElementById("undoBtn").onclick = undo;
  document.getElementById("redoBtn").onclick = redo;

  const handleClearAllLocalData = async () => {
    const confirmClear = await appConfirm(
      "Are you sure you want to clean local storage? This deletes all cached sessions, slide history versions, and stored PDFs in IndexedDB to free up disk space. Your currently active board will remain safe in memory.",
      "INFI-BOARD Storage",
      "Clear All Local Data",
      "danger",
    );
    if (!confirmClear) return;

    setStatus("Clearing local storage...");
    await clearAllLocalData();

    // If there is currently an open session on screen, re-save just its live snapshot so active work isn't lost
    if (pageItems.length && sessionId) {
      const liveSnapshot = buildCurrentSessionSnapshot();
      if (liveSnapshot) {
        remoteState.sessions.set(liveSnapshot.id, liveSnapshot);
        await queueLocalSessionSave(liveSnapshot, {
          flush: true,
          trustSnapshot: true,
        });
      }
    }
    await refreshSavedClassList().catch(() => null);
    setStatus("All local data cleared");
    if (typeof appAlert === "function") {
      await appAlert(
        "Local storage cleaned successfully! All accumulated old sessions and cached PDFs have been removed from IndexedDB.",
        "Storage Cleared",
      );
    }
  };

  const clearLocalBtn = document.getElementById("clearLocalDataBtn");
  if (clearLocalBtn) clearLocalBtn.onclick = handleClearAllLocalData;

  const sidebarClearLocalBtn = document.getElementById(
    "sidebarClearLocalDataBtn",
  );
  if (sidebarClearLocalBtn)
    sidebarClearLocalBtn.onclick = handleClearAllLocalData;

  if (document.getElementById("clearBtn"))
    document.getElementById("clearBtn").onclick = async () => {
      if (!currentItem()) return;

      const confirmClear = await appConfirm(
        "Clear this slide?",
        "INFI-BOARD",
        "Clear Slide",
        "danger",
      );
      if (!confirmClear) return;

      const pageId = currentPageId();

      // Save version before clearing
      if (typeof saveSlideVersion === "function") {
        await saveSlideVersion("Before clear slide");
      }

      const old = [...pageStrokes(pageId)];
      if (old.length === 0) return;

      pageHistory(pageId).push({
        type: "delete",
        removed: old.map((stroke, index) => ({ index, stroke })),
      });

      annotations[pageId] = [];
      redoHistory[pageId] = [];

      // Save version after clearing
      if (typeof saveSlideVersion === "function") {
        await saveSlideVersion("Slide cleared");
        await flushLocalPersistenceNow();
      }

      await saveClassSession({ silent: true, flushLocal: true });
      drawAnnotations();
      renderThumbnailsSoon();
    };

  document.getElementById("addBlankBtn").onclick = () =>
    addBlankLikeCurrentPage();
  document.getElementById("pwAddSlideBtn")?.addEventListener("click", () => {
    document.getElementById("addBlankBtn")?.click();
  });
  document.getElementById("whiteBoardBtn").onclick = () =>
    setCurrentBlankBackground("white");
  document.getElementById("greenBoardBtn").onclick = () =>
    setCurrentBlankBackground("green");
  document.getElementById("blackBoardBtn").onclick = () =>
    setCurrentBlankBackground("black");
  document.getElementById("ruledBoardBtn").onclick = () =>
    setCurrentBlankBackground("ruled");
  document.getElementById("gridBoardBtn").onclick = () =>
    setCurrentBlankBackground("grid");
  document.getElementById("dotsBoardBtn").onclick = () =>
    setCurrentBlankBackground("dots");

  // Custom background colour: applied straight to the current blank slide.
  const customBgColorInput = document.getElementById("customBgColorInput");
  if (customBgColorInput) {
    let customBgRaf = 0;
    let customBgPending = "#ffffff";
    // Dragging the picker fires a continuous stream of input events. Repainting
    // thumbnails, versions and autosave on every one of them is what hung the
    // board, so while dragging only the visible background layer is filled.
    customBgColorInput.oninput = (e) => {
      const hex = (e.target.value || "#ffffff").toLowerCase();
      if (!/^#[0-9a-f]{6}$/.test(hex)) return;
      customBgPending = hex;
      if (customBgRaf) return;
      customBgRaf = requestAnimationFrame(() => {
        customBgRaf = 0;
        if (!pdfCtx || currentItem()?.type !== "blank") return;
        pdfCtx.fillStyle = customBgPending;
        pdfCtx.fillRect(0, 0, drawCanvas.clientWidth, drawCanvas.clientHeight);
      });
    };
    customBgColorInput.onchange = (e) => {
      if (customBgRaf) {
        cancelAnimationFrame(customBgRaf);
        customBgRaf = 0;
      }
      const hex = (e.target.value || "#ffffff").toLowerCase();
      setCurrentBlankBackground(
        /^#[0-9a-f]{6}$/.test(hex) ? "color:" + hex : "white",
      );
    };
    const customBgCard = document.getElementById("customBgColorCard");
    if (customBgCard)
      customBgCard.addEventListener("click", () => customBgColorInput.click());
  }

  const clearLocalDataDockBtn = document.getElementById(
    "clearLocalDataDockBtn",
  );
  if (clearLocalDataDockBtn)
    clearLocalDataDockBtn.onclick = handleClearAllLocalData;

  const saveInfiCloudDockBtn = document.getElementById("saveInfiCloudDockBtn");
  if (saveInfiCloudDockBtn) {
    saveInfiCloudDockBtn.onclick = async () => {
      saveInfiCloudDockBtn.classList.add("is-saving");
      try {
        await saveClassSession({ silent: true, flushLocal: true });
        await uploadBoardToInfiCloud();
      } catch (err) {
        showStatusToast("Cloud upload failed: " + (err?.message || err));
      } finally {
        saveInfiCloudDockBtn.classList.remove("is-saving");
      }
    };
  }

  /* ============================================
       VIDEO / AUDIO BOARD OBJECTS (Note 3 parity)
       Stored as kind:"image" annotations carrying a poster frame so all the
       existing image bounds / hit-test / export / eraser-protection logic just
       works. mediaKind/mediaId tag them so a live <video>/<audio> overlay can
       be shown while the select tool is active.
       ============================================ */
  let mediaLayerEl = null;
  const mediaElements = new Map(); // annotationId -> DOM element
  const mediaObjectUrls = new Map(); // mediaId -> object URL

  function getMediaLayer() {
    if (mediaLayerEl && mediaLayerEl.isConnected) return mediaLayerEl;
    mediaLayerEl = document.getElementById("mediaLayer");
    if (!mediaLayerEl) {
      mediaLayerEl = document.createElement("div");
      mediaLayerEl.id = "mediaLayer";
      mediaLayerEl.className = "media-layer";
      if (stage) stage.appendChild(mediaLayerEl);
    }
    return mediaLayerEl;
  }

  function drawMediaBadge(ctx, stroke, w, h) {
    const rect = normalizedRect(stroke, w, h);
    const size = Math.max(20, Math.min(rect.width, rect.height) * 0.28);
    const cx = rect.x + rect.width / 2;
    const cy = rect.y + rect.height / 2;
    ctx.save();
    ctx.globalAlpha = Math.min(1, stroke.opacity ?? 1);
    ctx.fillStyle = "rgba(2, 6, 23, 0.55)";
    ctx.beginPath();
    ctx.arc(cx, cy, size * 0.6, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = "#e2e8f0";
    ctx.strokeStyle = "#e2e8f0";
    if (stroke.mediaKind === "audio") {
      // simple music note glyph
      ctx.lineWidth = Math.max(2, size * 0.12);
      ctx.beginPath();
      ctx.moveTo(cx - size * 0.18, cy + size * 0.22);
      ctx.lineTo(cx - size * 0.18, cy - size * 0.26);
      ctx.lineTo(cx + size * 0.24, cy - size * 0.34);
      ctx.lineTo(cx + size * 0.24, cy + size * 0.12);
      ctx.stroke();
      ctx.beginPath();
      ctx.ellipse(
        cx - size * 0.3,
        cy + size * 0.24,
        size * 0.14,
        size * 0.1,
        0,
        0,
        Math.PI * 2,
      );
      ctx.fill();
      ctx.beginPath();
      ctx.ellipse(
        cx + size * 0.12,
        cy + size * 0.14,
        size * 0.14,
        size * 0.1,
        0,
        0,
        Math.PI * 2,
      );
      ctx.fill();
    } else {
      // play triangle
      ctx.beginPath();
      ctx.moveTo(cx - size * 0.22, cy - size * 0.32);
      ctx.lineTo(cx - size * 0.22, cy + size * 0.32);
      ctx.lineTo(cx + size * 0.34, cy);
      ctx.closePath();
      ctx.fill();
    }
    ctx.restore();
  }

  async function ensureMediaObjectUrl(stroke) {
    if (!stroke || !stroke.mediaId) return "";
    const cached = mediaObjectUrls.get(stroke.mediaId);
    if (cached) return cached;
    const buffer = await loadLocalFileBuffer(stroke.mediaId);
    if (!buffer) return "";
    const blob = new Blob([buffer], {
      type: stroke.mediaMime || "application/octet-stream",
    });
    const url = URL.createObjectURL(blob);
    mediaObjectUrls.set(stroke.mediaId, url);
    return url;
  }

  function currentMediaStrokes() {
    return pageStrokes().filter(
      (s) => s.mediaKind === "video" || s.mediaKind === "audio",
    );
  }

  function mediaRectForStroke(stroke) {
    const w = drawCanvas.clientWidth;
    const h = drawCanvas.clientHeight;
    return normalizedRect(stroke, w, h);
  }

  function positionMediaOverlays() {
    if (!mediaLayerEl || !mediaLayerEl.isConnected) return;
    const active = new Set();
    for (const stroke of currentMediaStrokes()) {
      if (currentTool !== "select") continue;
      active.add(stroke.id);
      const el = mediaElements.get(stroke.id);
      if (!el) continue;
      const rect = mediaRectForStroke(stroke);
      el.style.left = Math.round(rect.x) + "px";
      el.style.top = Math.round(rect.y) + "px";
      el.style.width = Math.max(1, Math.round(rect.width)) + "px";
      el.style.height = Math.max(1, Math.round(rect.height)) + "px";
    }
    // Remove elements no longer on the board or not in select mode.
    for (const [id, el] of [...mediaElements.entries()]) {
      if (!active.has(id)) {
        try {
          el.pause && el.pause();
        } catch (e) {}
        el.remove();
        mediaElements.delete(id);
      }
    }
  }

  async function syncMediaOverlays() {
    const layer = getMediaLayer();
    const wanted = currentMediaStrokes();
    const show = currentTool === "select";
    if (!show) {
      positionMediaOverlays();
      return;
    }
    for (const stroke of wanted) {
      if (mediaElements.has(stroke.id)) continue;
      const url = await ensureMediaObjectUrl(stroke);
      // Re-check: tool may have changed while awaiting the blob read.
      if (currentTool !== "select") {
        positionMediaOverlays();
        return;
      }
      if (!url) continue;
      const el = document.createElement(
        stroke.mediaKind === "audio" ? "audio" : "video",
      );
      el.className =
        "media-el select-live" +
        (stroke.mediaKind === "audio" ? " audio-el" : "");
      el.src = url;
      el.controls = true;
      el.preload = "metadata";
      if (stroke.mediaKind === "video") {
        el.playsInline = true;
        el.setAttribute("playsinline", "");
      }
      el.addEventListener("pointerdown", (ev) => ev.stopPropagation());
      layer.appendChild(el);
      mediaElements.set(stroke.id, el);
    }
    positionMediaOverlays();
  }

  function releaseMediaUrl(mediaId) {
    const url = mediaObjectUrls.get(mediaId);
    if (url) {
      try {
        URL.revokeObjectURL(url);
      } catch (e) {}
      mediaObjectUrls.delete(mediaId);
    }
  }

  // Shrink a poster dataURL down to <=maxSide px so board payloads stay small.
  function shrinkPosterDataUrl(src, maxSide, quality) {
    return new Promise((resolve) => {
      const img = new Image();
      img.onload = () => {
        const scale = Math.min(
          1,
          maxSide / Math.max(1, img.naturalWidth, img.naturalHeight),
        );
        const cw = Math.max(1, Math.round(img.naturalWidth * scale));
        const ch = Math.max(1, Math.round(img.naturalHeight * scale));
        const c = document.createElement("canvas");
        c.width = cw;
        c.height = ch;
        const cctx = c.getContext("2d");
        cctx.fillStyle = "#0b1220";
        cctx.fillRect(0, 0, cw, ch);
        cctx.drawImage(img, 0, 0, cw, ch);
        try {
          resolve(c.toDataURL("image/jpeg", quality));
        } catch (e) {
          resolve(src);
        }
      };
      img.onerror = () => resolve(src);
      img.src = src;
    });
  }

  function grabVideoFramePoster(objectUrl) {
    return new Promise((resolve) => {
      const v = document.createElement("video");
      v.muted = true;
      v.playsInline = true;
      v.preload = "auto";
      v.src = objectUrl;
      let settled = false;
      const done = (val) => {
        if (!settled) {
          settled = true;
          resolve(val);
        }
      };
      const fail = () => done(null);
      const timer = setTimeout(fail, 6000);
      v.addEventListener("loadeddata", () => {
        try {
          v.currentTime = Math.min(0.5, (v.duration || 1) * 0.25);
        } catch (e) {
          clearTimeout(timer);
          done(null);
        }
      });
      v.addEventListener("seeked", () => {
        try {
          const c = document.createElement("canvas");
          const scale = Math.min(1, 480 / Math.max(1, v.videoWidth));
          c.width = Math.max(1, Math.round(v.videoWidth * scale));
          c.height = Math.max(1, Math.round(v.videoHeight * scale));
          c.getContext("2d").drawImage(v, 0, 0, c.width, c.height);
          clearTimeout(timer);
          done(c.toDataURL("image/jpeg", 0.6));
        } catch (e) {
          clearTimeout(timer);
          done(null);
        }
      });
      v.addEventListener("error", () => {
        clearTimeout(timer);
        done(null);
      });
    });
  }

  function makeAudioPoster(label) {
    const c = document.createElement("canvas");
    c.width = 480;
    c.height = 160;
    const ctx = c.getContext("2d");
    const g = ctx.createLinearGradient(0, 0, 480, 160);
    g.addColorStop(0, "#1e293b");
    g.addColorStop(1, "#0f172a");
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, 480, 160);
    ctx.strokeStyle = "#38bdf8";
    ctx.lineWidth = 3;
    ctx.beginPath();
    for (let x = 0; x <= 480; x += 6) {
      const y = 80 + Math.sin(x * 0.08) * 28 + Math.sin(x * 0.21) * 12;
      x === 0 ? ctx.moveTo(x, y) : ctx.lineTo(x, y);
    }
    ctx.stroke();
    ctx.fillStyle = "#e2e8f0";
    ctx.font = '800 20px "Plus Jakarta Sans", Arial, sans-serif';
    ctx.fillText("♪ " + String(label || "Audio").slice(0, 28), 14, 34);
    return c.toDataURL("image/jpeg", 0.7);
  }

  async function addMediaToCurrentSlide(file) {
    if (!file) return;
    const isVideo = /^video\//i.test(file.type || "");
    const isAudio = /^audio\//i.test(file.type || "");
    if (!isVideo && !isAudio) {
      setStatus("Only video or audio files supported");
      return;
    }

    setStatus("Importing media…");
    let buffer;
    try {
      buffer = await file.arrayBuffer();
    } catch (e) {
      setStatus("Could not read media file");
      return;
    }
    const mediaId = "media_" + createId("m");
    const mime = file.type || (isVideo ? "video/mp4" : "audio/mpeg");
    try {
      await persistLocalFileDoc({
        id: mediaId,
        sessionId: sessionId || (sessionId = createId("session")),
        classroomId: ClassroomOnboarding.getActiveId() || "",
        name: file.name || (isVideo ? "clip" : "audio"),
        mime,
        buffer,
        updatedAt: Date.now(),
      });
    } catch (e) {
      setStatus("Media too large to store locally");
      return;
    }

    const objectUrl = URL.createObjectURL(new Blob([buffer], { type: mime }));
    mediaObjectUrls.set(mediaId, objectUrl);

    let poster = null;
    let naturalW = 480,
      naturalH = 320;
    if (isVideo) {
      poster = await grabVideoFramePoster(objectUrl);
      if (!poster) poster = makeAudioPoster(file.name); // neutral fallback frame
    } else {
      poster = makeAudioPoster(file.name);
      naturalW = 480;
      naturalH = 160;
    }
    poster = await shrinkPosterDataUrl(poster, 480, 0.6);

    const aspect = naturalW / naturalH;
    const canvasW = drawCanvas.clientWidth || 1000;
    const canvasH = drawCanvas.clientHeight || 700;
    const wRatio = 0.42;
    const hRatio = (wRatio * canvasW) / aspect / canvasH;
    const startX = Math.max(0.05, 0.5 - wRatio / 2);
    const startY = Math.max(0.05, 0.5 - Math.min(hRatio, 0.6) / 2);
    const endX = Math.min(0.95, startX + wRatio);
    const endY = Math.min(0.95, startY + Math.min(hRatio, 0.6));

    const mediaStroke = {
      id: createId("media"),
      kind: "image",
      src: poster,
      mediaKind: isVideo ? "video" : "audio",
      mediaId,
      mediaMime: mime,
      start: { x: startX, y: startY },
      end: { x: endX, y: endY },
      aspectRatio: aspect,
      rotation: 0,
      opacity: 1,
      flipX: false,
      flipY: false,
      locked: false,
      strokeColor: "transparent",
      sizeRatio: 0.002,
    };

    pageStrokes().push(mediaStroke);
    pushEditHistory([{ id: mediaStroke.id, stroke: null }], "Media added");
    setTool("select");
    selectObject(mediaStroke, false);
    openObjectEditor();
    strokesBaseValid = false;
    drawAnnotations();
    syncMediaOverlays();
    autoSaveLight("Media added");
    renderThumbnailsSoon();
    setStatus("Media added — use Select tool to play");
  }

  function addImageToCurrentSlide(dataUrl) {
    if (!dataUrl) return;
    const img = new Image();
    img.onload = () => {
      const naturalW = img.naturalWidth || 400;
      const naturalH = img.naturalHeight || 300;
      const aspect = naturalW / naturalH;

      const wRatio = 0.38;
      const canvasW = drawCanvas.clientWidth || 1000;
      const canvasH = drawCanvas.clientHeight || 700;

      const hRatio = (wRatio * canvasW) / aspect / canvasH;

      const startX = Math.max(0.05, 0.5 - wRatio / 2);
      const startY = Math.max(0.05, 0.5 - hRatio / 2);
      const endX = Math.min(0.95, startX + wRatio);
      const endY = Math.min(0.95, startY + hRatio);

      const imageStroke = {
        id: createId("img"),
        kind: "image",
        src: dataUrl,
        start: { x: startX, y: startY },
        end: { x: endX, y: endY },
        aspectRatio: aspect,
        rotation: 0,
        opacity: 1,
        flipX: false,
        flipY: false,
        locked: false,
        strokeColor: "transparent",
        sizeRatio: 0.002,
      };

      const strokes = pageStrokes();
      strokes.push(imageStroke);

      pushEditHistory([{ id: imageStroke.id, stroke: null }], "Image added");

      setTool("select");
      selectObject(imageStroke, false);
      openObjectEditor();

      strokesBaseValid = false;
      drawAnnotations();
      autoSaveLight("Image added");
      renderThumbnailsSoon();
    };
    img.src = dataUrl;
  }

  document.getElementById("importBgBtn").onclick = () =>
    backgroundInput.click();

  const addImageBtnEl = document.getElementById("addImageBtn");
  const addImageSidebarBtnEl = document.getElementById("addImageSidebarBtn");
  const imageFileInputEl = document.getElementById("imageFileInput");

  if (addImageBtnEl) addImageBtnEl.onclick = () => imageFileInputEl?.click();
  const googleSearchDockBtn = document.getElementById("googleSearchDockBtn");

  if (googleSearchDockBtn) googleSearchDockBtn.onclick = openWebBrowser;
  if (addImageSidebarBtnEl)
    addImageSidebarBtnEl.onclick = () => imageFileInputEl?.click();

  if (imageFileInputEl) {
    imageFileInputEl.onchange = (e) => {
      const file = e.target.files?.[0];
      if (!file) return;
      const reader = new FileReader();
      reader.onload = (event) => {
        if (event.target?.result) {
          addImageToCurrentSlide(event.target.result);
        }
      };
      reader.readAsDataURL(file);
      imageFileInputEl.value = "";
    };
  }

  const addMediaSidebarBtnEl = document.getElementById("addMediaSidebarBtn");
  const mediaFileInputEl = document.getElementById("mediaFileInput");
  if (addMediaSidebarBtnEl)
    addMediaSidebarBtnEl.onclick = () => mediaFileInputEl?.click();
  if (mediaFileInputEl) {
    mediaFileInputEl.onchange = (e) => {
      const file = e.target.files?.[0];
      if (file) addMediaToCurrentSlide(file);
      mediaFileInputEl.value = "";
    };
  }

  const importPptxSidebarBtnEl = document.getElementById(
    "importPptxSidebarBtn",
  );
  const pptxFileInputEl = document.getElementById("pptxFileInput");
  if (importPptxSidebarBtnEl)
    importPptxSidebarBtnEl.onclick = () => pptxFileInputEl?.click();
  if (pptxFileInputEl) {
    pptxFileInputEl.onchange = (e) => {
      const file = e.target.files?.[0];
      if (file) importPptxFile(file);
      pptxFileInputEl.value = "";
    };
  }
  backgroundInput.onchange = async (event) => {
    const file = event.target.files?.[0];
    if (file) await importBackgroundFile(file);
    backgroundInput.value = "";
  };

  if (document.getElementById("saveClassBtn"))
    document.getElementById("saveClassBtn").onclick = async () => {
      await saveClassSession({ flushLocal: true });
      await saveSlideVersion("Classroom saved", currentPageId(), {
        force: true,
      });
      await flushLocalPersistenceNow();
    };
  document.getElementById("loadClassBtn").onclick = () =>
    loadClassSession(savedClasses.value);
  if (restoreLastSessionBtn) {
    if (restoreLastSessionBtn)
      restoreLastSessionBtn.onclick = () =>
        restoreLastLocalSession({ silent: false });
  }
  if (document.getElementById("exportBtn"))
    document.getElementById("exportBtn").onclick = exportAnnotatedPDF;
  if (document.getElementById("testINFI-CLOUDBtn"))
    document.getElementById("testINFI-CLOUDBtn").onclick = testInfiCloudSave;
  document
    .getElementById("importINFI-CLOUDJsonBtn")
    ?.addEventListener("click", openInfiCloudImportDialog);

  if (document.getElementById("sidebarToggleTop"))
    document.getElementById("sidebarToggleTop").onclick = () =>
      setSidebarOpen(!rightSidebar.classList.contains("open"));

  // Tapping the page counter pill (e.g. "4 / 16") in the bottom dock
  // toggles the slide navigator sidebar. Guarded so an accidental
  // double-invocation can never flip the state twice in one tap.
  function bindPageBadgeSidebarToggle() {
    const badge = document.getElementById("pageBadge");
    if (badge && !badge.dataset.sidebarBound) {
      badge.dataset.sidebarBound = "1";
      badge.title = "Click to open/close slides sidebar";
      badge.addEventListener("click", (e) => {
        e.preventDefault();
        e.stopPropagation();
        const isOpen = rightSidebar.classList.contains("open");
        setSidebarOpen(!isOpen);
      });
      badge.addEventListener("pointerdown", (e) => {
        e.stopPropagation();
      });
    }
  }
  bindPageBadgeSidebarToggle();
  setTimeout(bindPageBadgeSidebarToggle, 400);

  // Let the user drag the sidebar toggle icon anywhere on screen. A plain
  // tap (no real movement) still opens/closes the sidebar as before; the
  // icon only starts moving once the pointer travels past a small
  // threshold, so clicks aren't accidentally turned into drags.
  (function makeSidebarToggleDraggable() {
    const btn = document.getElementById("sidebarToggleTop");
    if (!btn) return;
    const root = document.documentElement;

    let dragging = false;
    let moved = false;
    let startX = 0,
      startY = 0;
    let offsetX = 0,
      offsetY = 0;

    function currentLeft() {
      return parseFloat(getComputedStyle(btn).left) || 0;
    }
    function currentTop() {
      return parseFloat(getComputedStyle(btn).top) || 0;
    }

    // The sidebar panel opens right where the icon currently is: its top
    // follows the icon's top, clamped so the panel keeps a sensible
    // minimum height instead of getting crushed if the icon sits low.
    function syncSidebarPanelToIcon(iconTop) {
      const minTop = 8;
      const bottomReserve = 74;
      const minPanelHeight = 260;
      const maxTop = Math.max(
        minTop,
        window.innerHeight - bottomReserve - minPanelHeight,
      );
      const panelTop = Math.max(minTop, Math.min(maxTop, iconTop));
      root.style.setProperty("--sbt-panel-top", panelTop + "px");
    }

    function setPosition(left, top) {
      const maxX = window.innerWidth - btn.offsetWidth - 4;
      const maxY = window.innerHeight - btn.offsetHeight - 4;
      const clampedLeft = Math.max(4, Math.min(maxX, left));
      const clampedTop = Math.max(4, Math.min(maxY, top));
      // Set as CSS custom properties on <html>, not plain left/top: the
      // button's position is controlled by !important stylesheet rules
      // (so it can still be repositioned for fullscreen/perf-mode/etc),
      // and only a custom property read via var(...) inside those rules
      // can win — a plain inline style.left would just get overridden
      // right back. Setting it on the root (rather than just the button)
      // also lets the sidebar panel — a separate element — read the same
      // value to open from wherever the icon now is.
      root.style.setProperty("--sbt-left", clampedLeft + "px");
      root.style.setProperty("--sbt-top", clampedTop + "px");
      btn.classList.add("sbt-free");
      syncSidebarPanelToIcon(clampedTop);
    }

    function clampToViewport() {
      if (!btn.classList.contains("sbt-free")) return;
      setPosition(currentLeft(), currentTop());
    }

    btn.addEventListener("pointerdown", (event) => {
      if (event.button !== undefined && event.button !== 0) return;
      dragging = true;
      moved = false;
      startX = event.clientX;
      startY = event.clientY;
      const rect = btn.getBoundingClientRect();
      offsetX = event.clientX - rect.left;
      offsetY = event.clientY - rect.top;
      btn.setPointerCapture?.(event.pointerId);
    });

    btn.addEventListener("pointermove", (event) => {
      if (!dragging) return;
      const dx = event.clientX - startX;
      const dy = event.clientY - startY;
      if (!moved && Math.hypot(dx, dy) > 6) {
        moved = true;
        btn.classList.add("dragging-handle");
      }
      if (!moved) return;
      setPosition(event.clientX - offsetX, event.clientY - offsetY);
    });

    const endDrag = (event) => {
      if (!dragging) return;
      dragging = false;
      btn.releasePointerCapture?.(event.pointerId);
      btn.classList.remove("dragging-handle");
    };
    btn.addEventListener("pointerup", endDrag);
    btn.addEventListener("pointercancel", endDrag);

    // Swallow the click that follows a real drag so it doesn't also
    // toggle the sidebar open/closed.
    btn.addEventListener(
      "click",
      (event) => {
        if (moved) {
          event.preventDefault();
          event.stopImmediatePropagation();
          moved = false;
        }
      },
      true,
    );

    // Keep the icon on-screen if the window/viewport changes size.
    window.addEventListener("resize", clampToViewport);
    window.addEventListener("orientationchange", clampToViewport);
  })();

  document.getElementById("sidebarCloseBtn").onclick = () =>
    setSidebarOpen(false);
  document.querySelectorAll("[data-sidebar-tab]").forEach((btn) => {
    btn.onclick = () => {
      document
        .querySelectorAll("[data-sidebar-tab]")
        .forEach((tab) => tab.classList.toggle("active", tab === btn));
      document.querySelectorAll(".sidebar-panel").forEach((panel) => {
        panel.classList.toggle(
          "active",
          panel.id === btn.dataset.sidebarTab + "Panel",
        );
      });
    };
  });
  function setThumbnailToggleVisual(hidden) {
    const button = document.getElementById("toggleThumbsBtn");
    const topButton = document.getElementById("pwHideThumbsTopBtn");
    if (button) {
      button.classList.toggle("is-hidden", hidden);
      button.innerHTML = `<i data-lucide="${hidden ? "eye" : "eye-off"}"></i><span>${hidden ? "Show" : "Hide"}</span>`;
    }
    if (topButton) {
      topButton.classList.toggle("is-hidden", hidden);
      topButton.title = hidden ? "Show thumbnails" : "Hide thumbnails";
      topButton.setAttribute(
        "aria-label",
        hidden ? "Show thumbnails" : "Hide thumbnails",
      );
      topButton.innerHTML = `<i data-lucide="${hidden ? "eye" : "eye-off"}"></i><span>${hidden ? "Show" : "Hide"}</span>`;
    }
    refreshIcons();
  }

  setThumbnailToggleVisual(thumbList?.classList.contains("hidden"));

  document.getElementById("toggleThumbsBtn")?.addEventListener("click", () => {
    const hidden = thumbList.classList.toggle("hidden");
    thumbnailSection.classList.toggle("is-collapsed", hidden);
    setThumbnailToggleVisual(hidden);
    if (!hidden) scheduleVisibleThumbnailRender(40, true);
  });
  document
    .getElementById("pwHideThumbsTopBtn")
    ?.addEventListener("click", () => {
      document.getElementById("toggleThumbsBtn")?.click();
    });
  thumbnailSection?.addEventListener(
    "scroll",
    () => scheduleVisibleThumbnailRender(140),
    { passive: true },
  );
  document.addEventListener("infiboard:perfmodechange", () => {
    clearPdfPageRenderCache();
    clearThumbnailCaches({ keepDom: true });
    markAllThumbnailsDirty();
    if (pageItems.length) {
      scheduleResizeRender();
      renderThumbnails();
    }
  });
  document.querySelectorAll("[data-utility]").forEach((btn) => {
    btn.onclick = () => openUtilityTool(btn.dataset.utility);
  });

  document.addEventListener("keydown", (event) => {
    if (event.key === "Escape") {
      if (rightSidebar.classList.contains("open")) {
        setSidebarOpen(false);
      }
      if (isTempSelectionActive()) {
        clearTempSelection(true);
      }
    }
  });

  document.addEventListener("pointerdown", (event) => {
    if (!rightSidebar.classList.contains("open")) return;
    const target = event.target;
    if (!target) return;
    if (rightSidebar.contains(target)) return;
    if (document.getElementById("sidebarToggleTop")?.contains(target)) return;
    if (objectEditorEl?.contains(target)) return;
    if (
      target.closest?.(
        ".bottom-docks, .topbar, .tool-popover, .object-editor, .floating-widget, .history-panel, .app-dialog-backdrop, .preview-banner, .export-progress-overlay",
      )
    )
      return;

    const clickedBoard =
      viewer.contains(target) ||
      stage.contains(target) ||
      target === drawCanvas ||
      target === pdfCanvas;
    if (clickedBoard) setSidebarOpen(false);
  });

  document.addEventListener("pointerdown", (event) => {
    if (!webBrowserWidget || webBrowserWidget.style.display === "none") return;
    const target = event.target;
    if (!target) return;
    if (webBrowserWidget.contains(target)) return;
    if (document.getElementById("googleSearchDockBtn")?.contains(target))
      return;

    const clickedBoard =
      viewer.contains(target) ||
      stage.contains(target) ||
      target === drawCanvas ||
      target === pdfCanvas;
    if (clickedBoard) {
      webBrowserWidget.style.display = "none";
    }
  });

  document.addEventListener("pointerdown", (event) => {
    if (!objectEditorEl?.classList.contains("open")) return;
    if (objectEditorEl.contains(event.target)) return;
    // Close editor when clicking outside it (including toolbar, sidebar)
    // Allow stage clicks only if in select mode â€” otherwise close
    if (stage.contains(event.target) && currentTool === "select") return;
    closeObjectEditor();
  });

  syncDrawControls();
  refreshIcons();
  upgradeShapePopoverWithIconTabs();

  classNameInput.addEventListener("change", () => {
    const sidebarTitle = document.getElementById("pwSidebarClassTitle");
    if (sidebarTitle)
      sidebarTitle.textContent = classNameInput.value.trim() || "INFI-BOARD";
    if (pageItems.length) saveClassSession({ silent: true, flushLocal: true });
  });

  window.addEventListener("resize", scheduleResizeRender);

  window.addEventListener("keydown", (event) => {
    const target = event.target;
    const isTypingField =
      target &&
      (target.tagName === "INPUT" ||
        target.tagName === "TEXTAREA" ||
        target.tagName === "SELECT" ||
        target.isContentEditable);
    if (isTypingField) return;

    if (event.ctrlKey || event.metaKey) {
      const key = event.key.toLowerCase();
      if (key === "z") undo();
      if (key === "y") redo();
      // The Copy button filled a clipboard nothing could empty; without these
      // the copied bundle was unreachable.
      if (key === "c" && getSelectedObjects().length) {
        event.preventDefault();
        copySelectedObjects();
      }
      if (key === "x" && getSelectedObjects().length) {
        event.preventDefault();
        copySelectedObjects();
        deleteSelectedObjects();
      }
      if (key === "v" && copiedObjectBundle?.length) {
        event.preventDefault();
        pasteCopiedObjects();
      }
    }

    if (event.key === "ArrowLeft") changePage(-1);
    if (event.key === "ArrowRight") changePage(1);

    if (event.key.toLowerCase() === "p") {
      _preferHighlighterDockIcon = false;
      setActiveTool("pen");
    }
    if (event.key.toLowerCase() === "h") {
      _preferHighlighterDockIcon = true;
      setActiveTool("highlighter");
    }
    if (event.key.toLowerCase() === "e") setActiveTool("eraser");
    if (event.key.toLowerCase() === "l") setActiveTool("line");
    if (event.key.toLowerCase() === "f") {
      event.preventDefault();
      toggleFullscreen();
    }
    // Note: Escape already exits fullscreen automatically via the browser's
    // native Fullscreen API â€” the "fullscreenchange" listener below keeps
    // the UI (icons, toolbar sizing, etc.) in sync when that happens.
  });

  /* NEW UI: Update classroom chip in topbar */
  function updateClassroomChip(classroom) {
    const chip = document.getElementById("classroomChip");
    const chipText = document.getElementById("classroomChipText");
    const sidebarTitle = document.getElementById("pwSidebarClassTitle");
    if (chip && chipText && classroom) {
      const name = classroom.classroomName || "INFI-BOARD";
      chipText.textContent = name;
      if (sidebarTitle) sidebarTitle.textContent = name;
      chip.classList.remove("co-hidden");
    }
  }

  /* NEW UI: Switch Classroom handler */
  if (document.getElementById("switchClassroomBtn"))
    document.getElementById("switchClassroomBtn").onclick = async () => {
      const appEl = document.querySelector(".app");
      await saveCurrentClassroomBeforeSwitch();
      appEl.classList.add("co-locked");
      ClassroomOnboarding.show(async (classroom) => {
        await openClassroomWithSplash(classroom, appEl);
      });
    };

  /* NEW UI: Modified boot with classroom onboarding gate */
  async function boot() {
    // Ensure onboarding is hidden and app is unlocked immediately on boot
    const onboardingEl = document.getElementById("classroomOnboarding");
    if (onboardingEl) {
      onboardingEl.classList.add("co-hidden", "hidden");
      onboardingEl.style.display = "none";
    }
    const appShell = document.querySelector(".app");
    if (appShell) {
      appShell.classList.remove("hidden", "co-locked");
      appShell.style.display = "";
    }
    document.getElementById("stage")?.classList.remove("hidden");
    applyPermanentFullscreenLayout();

    getCachedBackgroundImage(DEFAULT_SLIDE_BG_SRC);
    if (document.getElementById("switchClassroomBtn"))
      document.getElementById("switchClassroomBtn").textContent =
        "Switch Class";

    if (
      typeof ClassroomOnboarding === "undefined" ||
      !ClassroomOnboarding.init
    ) {
      setStatus("Initialization Error: ClassroomOnboarding module not found.");
      return;
    }

    try {
      updateSaveStatus("INFI-CLOUD_direct");
      await hydrateLocalPersistence();

      const restorableId = getRestorableSessionId("");
      const restorableSession = restorableId
        ? remoteState.sessions.get(restorableId)
        : null;
      if (!remoteState.activeClassroomId && restorableSession?.classroomId) {
        let classroom = remoteState.classrooms.find(
          (item) => item.id === restorableSession.classroomId,
        );
        if (!classroom) {
          classroom = upsertClassroomMemory({
            id: restorableSession.classroomId,
            classroomName: restorableSession.className || "Restored Classroom",
            createdAt: restorableSession.updatedAt || Date.now(),
            updatedAt: restorableSession.updatedAt || Date.now(),
            lastOpenedAt: Date.now(),
          });
        }
        remoteState.activeClassroomId = classroom.id;
        saveActiveClassroomToStorage(classroom.id);
      }

      let bootClassroom = ClassroomOnboarding.getActiveClassroom
        ? ClassroomOnboarding.getActiveClassroom()
        : null;
      if (!bootClassroom) {
        bootClassroom = upsertClassroomMemory({
          id: createId("classroom"),
          classroomName: "INFI-BOARD",
          createdAt: Date.now(),
          updatedAt: Date.now(),
          lastOpenedAt: Date.now(),
        });
        remoteState.activeClassroomId = bootClassroom.id;
        saveActiveClassroomToStorage(bootClassroom.id);
      }
      await activateClassroom(bootClassroom);
      // A smart board is writable the moment it opens, so land on a blank
      // page instead of the "no document loaded" placeholder.
      if (!pageItems.length) await addBlankPage(currentBlankBackground());
      setStatus("Ready");
    } catch (err) {
      console.error("ClassroomOnboarding init failed:", err);
      const ob = document.getElementById("classroomOnboarding");
      if (ob) {
        ob.classList.add("co-hidden", "hidden");
        ob.style.display = "none";
      }
      const app = document.querySelector(".app");
      if (app) {
        app.classList.remove("hidden", "co-locked");
        app.style.display = "";
      }
      document.getElementById("stage")?.classList.remove("hidden");
      setStatus("Initialization Error: " + err.message);
      setRestoreLastSessionVisible(!!getRestorableSessionId(""));
    }
  }

  // =============================================
  // PWA Integration & Install Banner Logic
  // =============================================
  let deferredInstallPrompt = null;
  let pwaDismissedThisTab = false;
  const pwaBanner = document.getElementById("pwaInstallBanner");
  const pwaInstallBtn = document.getElementById("pwaInstallBtn");
  const pwaLaterBtn = document.getElementById("pwaLaterBtn");
  const pwaFallback = document.getElementById("pwaFallbackText");
  const pwaInstallUtilityBtn = document.getElementById("pwaInstallUtilityBtn");

  const APP_ICON_PNG_192 = "assets/icon-192.png";
  const APP_ICON_PNG_512 = "assets/icon-512.png";

  function syncInlineHeadIcons() {
    const iconLink = document.querySelector('link[rel="icon"]');
    if (iconLink) {
      iconLink.href = APP_ICON_PNG_192;
      iconLink.type = "image/png";
      iconLink.sizes = "192x192";
    }
    const appleIcon = document.querySelector('link[rel="apple-touch-icon"]');
    if (appleIcon) {
      appleIcon.href = APP_ICON_PNG_192;
      appleIcon.sizes = "192x192";
    }
  }

  function registerInlineManifest() {
    // PWA manifest only makes sense when served over http(s). On file://
    // (double-clicked from a folder like Downloads), remove any static
    // manifest link and skip blob: manifest registration to avoid console warnings.
    if (window.location.protocol === "file:") {
      document.querySelectorAll('link[rel="manifest"]').forEach((el) => el.remove());
      return;
    }

    const existingLink =
      document.getElementById("staticManifestLink") ||
      document.querySelector('link[rel="manifest"]');
    const existingHref = existingLink?.getAttribute("href") || "";
    if (existingLink && existingHref && !existingHref.startsWith("blob:")) {
      return;
    }

    const manifest = {
      name: "INFI-BOARD — Smart Digital Whiteboard & PDF Annotation",
      short_name: "INFI-BOARD",
      description:
        "Offline-ready 60fps HTML5 digital whiteboard for classroom teaching, PDF & PowerPoint annotation, 3D geometry, and smart boards.",
      start_url: "/",
      scope: "/",
      display: "fullscreen",
      background_color: "#06080d",
      theme_color: "#06080d",
      orientation: "landscape",
      categories: ["education", "productivity", "utilities"],
      prefer_related_applications: false,
      icons: [
        {
          src: APP_ICON_PNG_192,
          sizes: "192x192",
          type: "image/png",
          purpose: "any",
        },
        {
          src: APP_ICON_PNG_512,
          sizes: "512x512",
          type: "image/png",
          purpose: "any",
        },
        {
          src: APP_ICON_PNG_512,
          sizes: "512x512",
          type: "image/png",
          purpose: "maskable",
        },
      ],
    };
    const blobUrl = URL.createObjectURL(
      new Blob([JSON.stringify(manifest)], {
        type: "application/manifest+json",
      }),
    );
    const link = existingLink || document.createElement("link");
    link.rel = "manifest";
    link.href = blobUrl;
    if (!link.parentNode) {
      document.head.appendChild(link);
    }
  }

  function isPwaStandalone() {
    return (
      window.matchMedia("(display-mode: standalone)").matches ||
      window.navigator.standalone === true
    );
  }

  function shouldShowBanner() {
    return !isPwaStandalone() && !pwaDismissedThisTab;
  }

  function showInstallBanner() {
    if (pwaBanner && shouldShowBanner()) pwaBanner.classList.add("show");
  }

  function hideInstallBanner() {
    if (pwaBanner) pwaBanner.classList.remove("show");
  }

  syncInlineHeadIcons();
  registerInlineManifest();

  function noteSingleFileOfflineLimit() {
    // Service workers require http(s). On file://, offline Service Worker
    // caching is unavailable, while local sessions, PDFs, annotations, and
    // history still persist locally in browser storage.
    if (window.location.protocol !== "file:") return;
    console.info(
      "INFI-BOARD file:// mode: Service Worker caching requires http(s); local session persistence remains active.",
    );
  }
  noteSingleFileOfflineLimit();

  window.addEventListener("beforeinstallprompt", (event) => {
    event.preventDefault();
    deferredInstallPrompt = event;
    syncInstallControls();
    showInstallBanner();
  });

  function syncInstallControls() {
    const installed = isPwaStandalone();
    if (pwaInstallUtilityBtn)
      pwaInstallUtilityBtn.classList.toggle("hidden", installed);
    if (pwaInstallBtn) pwaInstallBtn.disabled = installed;
    if (installed) hideInstallBanner();
  }

  function showInstallFallback() {
    if (pwaFallback) {
      pwaFallback.textContent = "Use browser menu \u2192 Add to Home Screen";
      pwaFallback.style.display = "block";
    }
    if (pwaBanner && !isPwaStandalone()) pwaBanner.classList.add("show");
    if (typeof showStatusToast === "function")
      showStatusToast("Use browser menu \u2192 Add to Home Screen");
  }

  async function requestInstallApp() {
    if (isPwaStandalone()) {
      syncInstallControls();
      return;
    }
    if (!deferredInstallPrompt) {
      showInstallFallback();
      return;
    }
    deferredInstallPrompt.prompt();
    const choice = await deferredInstallPrompt.userChoice;
    if (choice.outcome === "accepted") hideInstallBanner();
    deferredInstallPrompt = null;
    syncInstallControls();
  }

  if (pwaInstallBtn) pwaInstallBtn.onclick = requestInstallApp;
  if (pwaInstallUtilityBtn) pwaInstallUtilityBtn.onclick = requestInstallApp;

  if (pwaLaterBtn) {
    pwaLaterBtn.onclick = () => {
      pwaDismissedThisTab = true;
      hideInstallBanner();
    };
  }

  window.addEventListener("appinstalled", () => {
    pwaDismissedThisTab = true;
    hideInstallBanner();
    syncInstallControls();
  });
  window
    .matchMedia("(display-mode: standalone)")
    .addEventListener?.("change", syncInstallControls);
  syncInstallControls();

  // =============================================
  // Version History & Exporter System
  // =============================================
  let cachedPreviewState = null;
  let isPreviewMode = false;
  let previewingVersionNum = null;
  let lastSaveTimestamp = Date.now();

  function updateSaveStatus(state, lastSavedTime = null) {
    const container = document.getElementById("saveStatusContainer");
    const dot = document.getElementById("saveStatusDot");
    const text = document.getElementById("saveStatusText");
    if (!container || !dot || !text) return;

    container.style.opacity = "1";
    container.dataset.state = state;
    dot.className = "save-status-dot";

    if (state === "INFI-CLOUD_direct") {
      text.textContent = "INFI-CLOUD direct mode";
    } else if (state === "pdf_uploading") {
      dot.classList.add("saving");
      text.textContent = "Uploading PDF to INFI-CLOUD...";
    } else if (state === "local_saving") {
      dot.classList.add("saving");
      text.textContent = "Saving locally...";
    } else if (state === "local_saved") {
      text.textContent = lastSavedTime
        ? "Saved locally - " + lastSavedTime
        : "Saved locally";
    } else if (state === "cloud_waiting") {
      dot.classList.add("saving");
      text.textContent = "INFI-CLOUD Backup: Waiting...";
    } else if (state === "cloud_uploading") {
      dot.classList.add("saving");
      text.textContent = "INFI-CLOUD Backup: Uploading PDF...";
    } else if (state === "cloud_done") {
      text.textContent = "INFI-CLOUD Backup: Sent";
    } else if (
      state === "annotations_saving" ||
      state === "saving" ||
      state === "INFI-CLOUD_syncing"
    ) {
      dot.classList.add("saving");
      text.textContent = "Saving...";
    } else if (state === "saved" || state === "INFI-CLOUD_synced") {
      text.textContent = "Saved to INFI-CLOUD";
    } else if (state === "offline") {
      text.textContent = "Saved locally; internet required for INFI-CLOUD";
    } else if (state === "temporary") {
      text.textContent = "Saved locally";
    } else if (
      state === "INFI-CLOUD_failed" ||
      state === "retry" ||
      state === "INFI-CLOUD_retry"
    ) {
      dot.classList.add("saving");
      text.textContent =
        state === "retry" ? "Local save retrying" : "INFI-CLOUD save failed";
    } else if (state === "last_saved") {
      text.textContent = lastSavedTime
        ? "Saved locally - " + lastSavedTime
        : "Saved locally";
    }
  }

  function startSaveStatusTicker() {
    setInterval(() => {
      if (!lastSaveTimestamp) return;
      const activeState =
        document.getElementById("saveStatusContainer")?.dataset.state || "";
      if (
        activeState === "annotations_saving" ||
        activeState === "pdf_uploading" ||
        activeState === "INFI-CLOUD_failed"
      )
        return;
      const diff = Date.now() - lastSaveTimestamp;
      const secs = Math.floor(diff / 1000);
      if (secs < 60) {
        updateSaveStatus("last_saved", "just now");
      } else {
        const mins = Math.floor(secs / 60);
        updateSaveStatus("last_saved", `${mins}m ago`);
      }
    }, 30000);
  }

  function historyVersionLimit() {
    return isPerfMode() ? 18 : 50;
  }

  function shouldThrottleHistoryVersion(actionText, doc, options = {}) {
    if (!isPerfMode() || options.force) return false;
    const lower = String(actionText || "").toLowerCase();
    const isStructural =
      lower.includes("pdf opened") ||
      lower.includes("new slide") ||
      lower.includes("deleted") ||
      lower.includes("reordered") ||
      lower.includes("restored") ||
      lower.includes("background") ||
      lower.includes("exported") ||
      lower.includes("classroom saved");
    if (isStructural) return false;
    const last = doc?.versions?.[0];
    if (!last) return false;
    return Date.now() - (last.createdAt || 0) < 9000;
  }

  async function saveSlideVersion(
    actionText,
    pageId = currentPageId(),
    options = {},
  ) {
    const classroomId = ClassroomOnboarding.getActiveId();
    if (!classroomId || !pageId) return;

    const item = pageItems.find((page) => page.id === pageId);
    if (!item) return;
    if (!options.silent) updateSaveStatus("annotations_saving");

    const docKey = classroomId + "_" + pageId;
    let doc = await getHistoryDoc(docKey);
    if (!doc) {
      doc = {
        id: docKey,
        classroomId: classroomId,
        pageId: pageId,
        versions: [],
      };
    }
    if (shouldThrottleHistoryVersion(actionText, doc, options)) return doc;

    const pageItemCopy = cloneForStorage(item);
    const annotationsCopy = cloneForStorage(pageStrokes(pageId));
    const nextVer = doc.versions.length
      ? Math.max(...doc.versions.map((v) => v.versionNumber)) + 1
      : 1;
    const newVersion = {
      versionNumber: nextVer,
      action: actionText || "Auto saved",
      createdAt: Date.now(),
      pageItem: pageItemCopy,
      annotations: annotationsCopy,
    };

    doc.versions.unshift(newVersion);
    const maxVersions = historyVersionLimit();
    if (doc.versions.length > maxVersions)
      doc.versions = doc.versions.slice(0, maxVersions);
    doc.updatedAt = Date.now();
    doc.sessionId = sessionId || "";
    await putHistoryDoc(doc);
    scheduleAnnotationInfiCloudSave(actionText || "Auto saved");

    if (
      options.updatePanel !== false &&
      !document.getElementById("historyPanel").classList.contains("hidden")
    ) {
      renderHistoryPanel();
    }
  }

  async function previewSlideVersion(version) {
    if (isPreviewMode) {
      await exitPreviewMode();
    }

    cachedPreviewState = {
      pageItem: JSON.parse(JSON.stringify(currentItem())),
      annotations: JSON.parse(JSON.stringify(pageStrokes())),
    };

    isPreviewMode = true;
    previewingVersionNum = version.versionNumber;

    const activeIdx = currentIndex;
    pageItems[activeIdx] = JSON.parse(JSON.stringify(version.pageItem));
    annotations[version.pageItem.id] = JSON.parse(
      JSON.stringify(version.annotations),
    );

    await renderCurrentPage();

    document.getElementById("previewVersionNum").textContent =
      version.versionNumber;
    document.getElementById("previewActionText").textContent = version.action;
    document.getElementById("previewBanner").classList.remove("hidden");

    drawCanvas.style.pointerEvents = "none";
    drawCanvas.style.cursor = "not-allowed";

    if (!document.getElementById("historyPanel").classList.contains("hidden")) {
      renderHistoryPanel();
    }
  }

  async function exitPreviewMode() {
    if (!isPreviewMode || !cachedPreviewState) return;

    const activeIdx = currentIndex;
    pageItems[activeIdx] = JSON.parse(
      JSON.stringify(cachedPreviewState.pageItem),
    );
    annotations[cachedPreviewState.pageItem.id] = JSON.parse(
      JSON.stringify(cachedPreviewState.annotations),
    );

    isPreviewMode = false;
    cachedPreviewState = null;
    previewingVersionNum = null;

    drawCanvas.style.pointerEvents = "auto";
    drawCanvas.style.cursor = "crosshair";

    document.getElementById("previewBanner").classList.add("hidden");

    await renderCurrentPage();

    if (!document.getElementById("historyPanel").classList.contains("hidden")) {
      renderHistoryPanel();
    }
  }

  async function restoreSlideVersion(versionNumber, versionsList) {
    const version = versionsList.find((v) => v.versionNumber === versionNumber);
    if (!version) return;

    const ok = await appConfirm(
      `Restore to version #${versionNumber} (${version.action})?`,
      "INFI-BOARD",
      "Restore version",
      "success",
    );
    if (!ok) return;

    if (isPreviewMode) {
      isPreviewMode = false;
      cachedPreviewState = null;
      previewingVersionNum = null;
      drawCanvas.style.pointerEvents = "auto";
      drawCanvas.style.cursor = "crosshair";
      document.getElementById("previewBanner").classList.add("hidden");
    }

    const activeIdx = currentIndex;
    pageItems[activeIdx] = JSON.parse(JSON.stringify(version.pageItem));
    annotations[version.pageItem.id] = JSON.parse(
      JSON.stringify(version.annotations),
    );
    annotationHistory[version.pageItem.id] = [];
    redoHistory[version.pageItem.id] = [];

    await renderCurrentPage();
    renderThumbnails();
    await saveClassSession({ silent: true, flushLocal: true });
    await saveSlideVersion("Restored previous version");
    await flushLocalPersistenceNow();

    showStatusToast(`Version #${versionNumber} restored`);
  }

  function historyTimeAgo(ts) {
    const diff = Date.now() - ts;
    const secs = Math.floor(diff / 1000);
    if (secs < 10) return "Just now";
    if (secs < 60) return secs + "s ago";
    const mins = Math.floor(secs / 60);
    if (mins < 60) return mins + " min ago";
    const hrs = Math.floor(mins / 60);
    if (hrs < 24) return hrs + " hr" + (hrs > 1 ? "s" : "") + " ago";
    const days = Math.floor(hrs / 24);
    if (days < 7) return days + " day" + (days > 1 ? "s" : "") + " ago";
    return new Date(ts).toLocaleDateString();
  }

  function getHistoryActionIcon(action) {
    const lower = String(action || "").toLowerCase();
    if (lower.includes("pen") || lower.includes("stroke")) return "pen-line";
    if (lower.includes("eraser")) return "eraser";
    if (lower.includes("shape")) return "shapes";
    if (lower.includes("line") || lower.includes("arrow"))
      return "corner-down-right";
    if (lower.includes("text")) return "type";
    if (
      lower.includes("move") ||
      lower.includes("resize") ||
      lower.includes("edit")
    )
      return "move";
    if (lower.includes("delete")) return "trash-2";
    if (
      lower.includes("duplicate") ||
      lower.includes("copy") ||
      lower.includes("paste")
    )
      return "copy";
    if (lower.includes("clear") || lower.includes("slide")) return "x-circle";
    if (lower.includes("pdf")) return "file-text";
    if (lower.includes("page") || lower.includes("blank")) return "plus-square";
    if (lower.includes("undo")) return "undo-2";
    if (lower.includes("redo")) return "redo-2";
    if (lower.includes("save")) return "save";
    return "clock";
  }

  function escapeHtml(value) {
    const span = document.createElement("span");
    span.textContent = String(value ?? "");
    return span.innerHTML;
  }

  function formatHistoryDate(ts) {
    if (!ts) return "Not yet";
    return new Date(ts).toLocaleString([], {
      year: "numeric",
      month: "short",
      day: "numeric",
      hour: "2-digit",
      minute: "2-digit",
    });
  }

  async function renderHistoryPanel() {
    const listEl = document.getElementById("historyList");
    if (!listEl) return;

    const activeId = ClassroomOnboarding.getActiveId();
    if (!activeId) {
      listEl.innerHTML =
        '<div class="history-empty">No classroom selected</div>';
      return;
    }

    const classroom = ClassroomOnboarding.getClassroom(activeId);
    document.getElementById("historyClassroomName").textContent = classroom
      ? classroom.classroomName
      : "Classroom History";

    const pageId = currentPageId();
    if (!pageId) {
      document.getElementById("historySubTitle").textContent =
        "No slide selected";
      document.getElementById("historyLastSaved").textContent =
        "Last saved: Not yet";
      listEl.innerHTML =
        '<div class="history-empty">Open a PDF or add a blank slide to start slide history.</div>';
      return;
    }

    const pageNumStr =
      typeof currentIndex !== "undefined"
        ? `Page ${currentIndex + 1}`
        : "Slide";
    document.getElementById("historySubTitle").textContent =
      `${pageNumStr} versions`;

    const docKey = `${activeId}_${pageId}`;
    const doc = await getHistoryDoc(docKey);
    const lastVersion = doc?.versions?.[0];
    document.getElementById("historyLastSaved").textContent = lastVersion
      ? `Last saved: ${formatHistoryDate(lastVersion.createdAt)}`
      : "Last saved: Not yet";

    if (!doc || !doc.versions || !doc.versions.length) {
      listEl.innerHTML =
        '<div class="history-empty">No slide history yet.<br>Actions will appear here as you work.</div>';
      return;
    }

    let html = "";
    for (const item of doc.versions) {
      const iconName = getHistoryActionIcon(item.action);
      const timeStr = historyTimeAgo(item.createdAt);
      const exactTime = formatHistoryDate(item.createdAt);
      const isCurrentlyPreviewing =
        isPreviewMode && previewingVersionNum === item.versionNumber;
      const actionText = escapeHtml(item.action || "Auto saved");

      html += `<div class="history-item ${isCurrentlyPreviewing ? "preview-active" : ""}" style="display: flex; flex-direction: column; gap: 8px; padding: 12px; border-bottom: 1px solid rgba(255,255,255,0.06); background: ${isCurrentlyPreviewing ? "rgba(220,104,3,0.1)" : "transparent"};">
          <div style="display: flex; justify-content: space-between; align-items: flex-start;">
            <div class="history-action" style="font-weight: 700; color: #fff;">
              <i data-lucide="${iconName}" class="history-action-icon" style="margin-right: 6px; vertical-align: middle;"></i>
              v${item.versionNumber}: ${actionText}
            </div>
            <div class="history-meta" style="font-size: 11px; color: var(--muted);" title="${escapeHtml(exactTime)}">${timeStr}</div>
          </div>
          <div style="display: flex; gap: 8px; justify-content: flex-end; margin-top: 4px;">
            ${
              isCurrentlyPreviewing
                ? `<button class="exit-preview-item-btn" style="padding: 4px 8px; font-size: 10px; border-radius: 6px; font-weight: 700; background: rgba(220, 104, 3, 0.2); color: #f97316; border: 1px solid rgba(249, 115, 22, 0.4); cursor: pointer;">Exit Preview</button>`
                : `<button class="preview-item-btn" data-ver="${item.versionNumber}" style="padding: 4px 8px; font-size: 10px; border-radius: 6px; font-weight: 700; background: rgba(255,255,255,0.1); color: #fff; border: none; cursor: pointer;">Preview</button>`
            }
            <button class="restore-item-btn" data-ver="${item.versionNumber}" style="padding: 4px 8px; font-size: 10px; border-radius: 6px; font-weight: 700; background: rgba(34, 197, 94, 0.15); color: #4ade80; border: 1px solid rgba(74, 222, 128, 0.3); cursor: pointer;">Restore</button>
            <button class="infi-cloud-item-btn" data-ver="${item.versionNumber}" title="Send this version's PDF to INFI-CLOUD" style="padding: 4px 8px; font-size: 10px; border-radius: 6px; font-weight: 700; background: rgba(59, 130, 246, 0.15); color: #60a5fa; border: 1px solid rgba(96, 165, 250, 0.3); cursor: pointer; display: flex; align-items: center; gap: 4px;">
              <i data-lucide="send" style="width: 11px; height: 11px;"></i> INFI-CLOUD
            </button>
          </div>
        </div>`;
    }

    listEl.innerHTML = html;

    const previewBtns = listEl.querySelectorAll(".preview-item-btn");
    previewBtns.forEach((btn) => {
      btn.onclick = async () => {
        const ver = parseInt(btn.getAttribute("data-ver"));
        const version = doc.versions.find((v) => v.versionNumber === ver);
        if (version) previewSlideVersion(version);
      };
    });

    const exitPreviewBtns = listEl.querySelectorAll(".exit-preview-item-btn");
    exitPreviewBtns.forEach((btn) => {
      btn.onclick = () => {
        exitPreviewMode();
      };
    });

    const restoreBtns = listEl.querySelectorAll(".restore-item-btn");
    restoreBtns.forEach((btn) => {
      btn.onclick = async () => {
        const ver = parseInt(btn.getAttribute("data-ver"));
        restoreSlideVersion(ver, doc.versions);
      };
    });

    const cloudBtns = listEl.querySelectorAll(".infi-cloud-item-btn");
    cloudBtns.forEach((btn) => {
      btn.onclick = async (e) => {
        e.stopPropagation();
        if (btn.disabled) return; // avoid double-tap sending it twice
        const ver = parseInt(btn.getAttribute("data-ver"));
        const version = doc.versions.find((v) => v.versionNumber === ver);
        if (!version) return;
        btn.disabled = true;
        const originalHtml = btn.innerHTML;
        btn.innerHTML = "Sending...";
        try {
          // Send the FULL multi-page annotated PDF (every slide in the whole board,
          // with all annotations) instead of just this single slide/version, using
          // this version's label as the INFI-CLOUD caption/name.
          await sendPdfToInfiCloud(version.action || "");
        } finally {
          btn.disabled = false;
          btn.innerHTML = originalHtml;
          if (typeof lucide !== "undefined" && lucide.createIcons)
            lucide.createIcons();
        }
      };
    });

    if (typeof lucide !== "undefined" && lucide.createIcons) {
      lucide.createIcons();
    }
  }

  function toggleHistoryPanel() {
    const panel = document.getElementById("historyPanel");
    if (!panel) return;
    const isHidden = panel.classList.contains("hidden");
    if (isHidden) {
      renderHistoryPanel();
      panel.classList.remove("hidden");
    } else {
      exitPreviewMode();
      panel.classList.add("hidden");
    }
  }

  function getAnnotationLabel(stroke) {
    if (!stroke) return "Object added";
    const kind = stroke.kind || stroke.tool || "";
    if (kind === "image") return "Image added";
    if (kind === "text") return "Text added";
    if (kind === "line") return "Line/arrow added";
    if (
      kind === "shape" &&
      (stroke.shape === "line" || stroke.shape === "arrow")
    )
      return "Line/arrow added";
    if (kind === "shape") return "Shape added";
    if (
      kind === "rect" ||
      kind === "circle" ||
      kind === "ellipse" ||
      kind === "triangle" ||
      kind === "star" ||
      kind === "diamond" ||
      kind === "polygon" ||
      kind === "hexagon"
    )
      return "Shape added";
    if (stroke.tool === "pen" || kind === "pen") return "Pen stroke added";
    if (stroke.tool === "pencil" || kind === "pencil")
      return "Pencil stroke added";
    if (stroke.tool === "highlighter" || kind === "highlighter")
      return "Highlighter stroke added";
    if (stroke.points) return "Pen stroke added";
    if (stroke.start && stroke.end) return "Shape added";
    return "Object added";
  }

  if (document.getElementById("historyBtn"))
    document.getElementById("historyBtn").onclick = toggleHistoryPanel;

  document.getElementById("historyCloseBtn").onclick = () => {
    exitPreviewMode();
    document.getElementById("historyPanel").classList.add("hidden");
  };

  const INFI_CLOUD_MAX_BYTES = 15 * 1024 * 1024; // hard cap: manual-save backups must stay under 15MB

  function showInfiCloudSaveProgress(title, detail) {
    const overlay = document.getElementById("exportProgressOverlay");
    const titleEl = document.getElementById("exportProgressTitle");
    const detailEl = document.getElementById("exportProgressDetail");
    if (!overlay) return;
    overlay.classList.remove("hidden");
    if (titleEl) titleEl.textContent = title;
    if (detailEl) detailEl.textContent = detail;
  }

  function hideInfiCloudSaveProgress() {
    document.getElementById("exportProgressOverlay")?.classList.add("hidden");
  }

  // ---- "Save to INFI-CLOUD" upload overlay -------------------------------
  // Compresses every slide (background + ink) into one PDF and posts it to
  // INFI-CLOUD, reporting real per-slide progress.
  let infiCloudUploadBusy = false;

  function setInfiCloudUploadProgress(ratio, text) {
    const percent = Math.max(0, Math.min(100, Math.round(ratio * 100)));
    const fill = document.getElementById("infiCloudUploadFill");
    const label = document.getElementById("infiCloudUploadPercent");
    if (fill) fill.style.width = percent + "%";
    if (label) label.textContent = percent + "%";
    if (text) {
      const status = document.getElementById("infiCloudUploadStatus");
      if (status) status.textContent = text;
    }
  }

  function closeInfiCloudUploadModal() {
    const modal = document.getElementById("infiCloudUploadModal");
    if (!modal) return;
    modal.classList.remove("done", "failed");
    modal.classList.add("hidden");
  }

  async function uploadBoardToInfiCloud() {
    if (infiCloudUploadBusy) return;
    if (!pageItems.length) {
      setStatus("Nothing on the board to upload");
      showStatusToast("Nothing on the board to upload");
      return;
    }
    if (!(await ensureInfiCloudProxyAuth())) {
      setStatus("INFI-CLOUD upload cancelled");
      return;
    }
    infiCloudUploadBusy = true;
    closePopovers();
    const modal = document.getElementById("infiCloudUploadModal");
    // Keep the overlay out of the .app stacking context so it always paints
    // above the body-level tool popovers.
    if (modal && modal.parentElement !== document.body)
      document.body.appendChild(modal);
    modal?.classList.remove("hidden", "done", "failed");
    setInfiCloudUploadProgress(
      0,
      "Compressing slides & uploading PDF to INFI-CLOUD...",
    );

    try {
      await new Promise((r) => setTimeout(r, 40)); // let the modal paint first
      let PdfConstructor = window.jspdf?.jsPDF;
      if (!PdfConstructor) {
        await loadExternalScript(
          "https://unpkg.com/jspdf@2.5.1/dist/jspdf.umd.min.js",
        );
        PdfConstructor = window.jspdf?.jsPDF;
      }
      if (!PdfConstructor) throw new Error("PDF library unavailable");

      const total = pageItems.length;
      let pdfScale = total > 35 ? 0.8 : total > 15 ? 1.0 : 1.2;
      const pdfBlob = await buildAnnotatedPdfBlob(
        PdfConstructor,
        pdfScale,
        0.72,
        (index, count) =>
          setInfiCloudUploadProgress(
            0.05 + 0.75 * (index / count),
            `Compressing slide ${index + 1} of ${count}...`,
          ),
      );
      if (!pdfBlob) throw new Error("Nothing to export");
      if (pdfBlob.size > INFI_CLOUD_MAX_BYTES) {
        throw new Error(
          `PDF is ${(pdfBlob.size / 1048576).toFixed(1)} MB (channel limit 15 MB)`,
        );
      }

      setInfiCloudUploadProgress(
        0.85,
        "Uploading PDF to INFI-CLOUD...",
      );
      const fileName = `${safeClassName() || "INFI-BOARD"}_Notes.pdf`;
      await uploadPdfToInfiCloud(
        new File([pdfBlob], fileName, { type: "application/pdf" }),
      );

      setInfiCloudUploadProgress(1, "✅ Uploaded to INFI-CLOUD!");
      modal?.classList.add("done");
      setTimeout(closeInfiCloudUploadModal, 1800);
    } catch (error) {
      console.error("INFI-CLOUD PDF upload failed", error);
      setInfiCloudUploadProgress(
        1,
        "Upload failed: " + (error?.message || "unknown error"),
      );
      modal?.classList.add("failed");
      updateSaveStatus("retry");
      setTimeout(closeInfiCloudUploadModal, 2600);
    } finally {
      infiCloudUploadBusy = false;
    }
  }

  async function buildAnnotatedPdfBlob(
    PdfConstructor,
    pdfScale,
    imgQuality,
    onProgress,
  ) {
    let outputPdf = null;
    const exportCanvas = document.createElement("canvas");
    const ctx = exportCanvas.getContext("2d", { alpha: false });

    for (let i = 0; i < pageItems.length; i++) {
      if (typeof onProgress === "function") onProgress(i, pageItems.length);
      const item = pageItems[i];
      let w = 1920;
      let h = 1080;

      if (item.type === "pdf" && pdfDoc) {
        const page = await pdfDoc.getPage(item.pdfPage);
        const viewport = page.getViewport({ scale: pdfScale });
        w = viewport.width;
        h = viewport.height;
        exportCanvas.width = w;
        exportCanvas.height = h;
        await page.render({ canvasContext: ctx, viewport }).promise;
        ctx.setTransform(1, 0, 0, 1, 0, 0);
      } else {
        exportCanvas.width = w;
        exportCanvas.height = h;
        await drawBlankBackgroundOnCanvasAsync(ctx, item, w, h);
      }

      drawStrokesForExport(ctx, annotations[item.id] || [], w, h);

      const imageData = exportCanvas.toDataURL("image/jpeg", imgQuality);
      const orientation = w > h ? "landscape" : "portrait";

      if (!outputPdf) {
        outputPdf = new PdfConstructor({
          orientation,
          unit: "pt",
          format: [w, h],
          compress: true,
        });
      } else {
        outputPdf.addPage([w, h], orientation);
      }
      outputPdf.addImage(imageData, "JPEG", 0, 0, w, h);
      ctx.clearRect(0, 0, w, h);
    }

    exportCanvas.width = 0;
    exportCanvas.height = 0;
    return outputPdf ? outputPdf.output("blob") : null;
  }

  async function getBackupInfiCloudTarget() {
    let { token: botToken, chatId } = InfiCloudCoordSync.getCredentials();
    if (!botToken && typeof INFI_CLOUD_BOT_TOKEN !== "undefined")
      botToken = INFI_CLOUD_BOT_TOKEN;
    if (!chatId && typeof INFI_CLOUD_CHANNEL_ID !== "undefined")
      chatId = INFI_CLOUD_CHANNEL_ID;

    if (hasDirectInfiCloudCredentials(botToken, chatId)) {
      return {
        endpoint: resolveInfiCloudEndpoint("sendDocument", botToken),
        chatId,
        usesProxy: false,
      };
    }
    if (await ensureInfiCloudProxyAuth()) {
      if (canUseInfiCloudProxy()) {
        return {
          endpoint: resolveInfiCloudEndpoint("sendDocument", ""),
          chatId: "",
          usesProxy: true,
        };
      }
    }
    return null;
  }

  async function sendPdfToInfiCloud(customName = "") {
    // Show the loading icon immediately so the user gets feedback the moment
    // a manual save is triggered from History, before compression even starts.
    showInfiCloudSaveProgress("Saving to INFI-CLOUD...", "Compressing PDF...");
    try {
      const target = await getBackupInfiCloudTarget();
      if (!target) {
        showStatusToast("INFI-CLOUD export failed: Missing credentials or access key");
        return;
      }

      updateSaveStatus("cloud_uploading");

      // Force browser to paint the UI update before freezing the thread with heavy PDF rendering
      await new Promise((r) => setTimeout(r, 50));
      let PdfConstructor = window.jspdf?.jsPDF;
      if (!PdfConstructor) {
        await new Promise((resolve, reject) => {
          if (window.jspdf?.jsPDF) {
            resolve();
            return;
          }
          const script = document.createElement("script");
          script.src = "https://unpkg.com/jspdf@2.5.1/dist/jspdf.umd.min.js";
          script.onload = resolve;
          script.onerror = () =>
            reject(new Error("Failed to load jsPDF library."));
          document.head.appendChild(script);
        });
        PdfConstructor = window.jspdf?.jsPDF;
      }

      if (!PdfConstructor) return;

      // Start from the same size-tiered baseline as before, then keep compressing
      // further (lower render scale + lower JPEG quality) until the blob is
      // actually confirmed under 15MB, instead of just hoping the baseline is enough.
      let pdfScale = 1.2;
      let imgQuality = 0.75;
      if (pageItems.length > 15) {
        pdfScale = 1.0;
        imgQuality = 0.65;
      }
      if (pageItems.length > 35) {
        pdfScale = 0.75;
        imgQuality = 0.5;
      }

      let pdfBlob = null;
      const maxAttempts = 4;
      for (let attempt = 0; attempt < maxAttempts; attempt++) {
        showInfiCloudSaveProgress(
          "Saving to INFI-CLOUD...",
          attempt === 0
            ? "Compressing PDF..."
            : `Still over 15MB, compressing further (pass ${attempt + 1})...`,
        );
        await new Promise((r) => setTimeout(r, 30));

        pdfBlob = await buildAnnotatedPdfBlob(
          PdfConstructor,
          pdfScale,
          imgQuality,
        );
        if (!pdfBlob) break;
        if (pdfBlob.size <= INFI_CLOUD_MAX_BYTES || attempt === maxAttempts - 1)
          break;

        // Tighten scale and quality for the next pass
        pdfScale = Math.max(0.4, pdfScale * 0.75);
        imgQuality = Math.max(0.25, imgQuality - 0.15);
      }

      if (!pdfBlob) return;

      const classroom = ClassroomOnboarding.getClassroom(
        ClassroomOnboarding.getActiveId(),
      );
      const cName = classroom ? classroom.classroomName : "Classroom";
      const filename = `INFI-BOARD_${cName.replace(/[^\w\-]+/g, "_")}_ManualSave.pdf`;
      const sizeMB = (pdfBlob.size / (1024 * 1024)).toFixed(2);

      showInfiCloudSaveProgress(
        "Saving to INFI-CLOUD...",
        `Uploading (${sizeMB} MB)...`,
      );

      const formData = new FormData();
      if (target.chatId) formData.append("chat_id", target.chatId);
      formData.append("document", pdfBlob, filename);
      formData.append(
        "caption",
        `📝 Manual Save: ${customName || "Unnamed Version"}\nClassroom: ${cName}\nSize: ${sizeMB} MB`,
      );

      const cloudResp = await fetchInfiCloud(
        target.endpoint,
        {
          method: "POST",
          body: formData,
        },
        target.usesProxy,
      );

      if (cloudResp.ok) {
        console.log("[INFI-CLOUD] PDF sent successfully.");
        showStatusToast("Backup sent to INFI-CLOUD!");
        updateSaveStatus("cloud_done");
        setTimeout(() => updateSaveStatus("local_saved"), 5000);
      } else {
        console.error("[INFI-CLOUD] Upload failed:", await cloudResp.text());
        updateSaveStatus("retry");
        showStatusToast("INFI-CLOUD upload failed!");
      }
    } catch (err) {
      console.error("[INFI-CLOUD] Error processing upload:", err);
      updateSaveStatus("retry");
      showStatusToast("INFI-CLOUD upload failed!");
      appAlert("INFI-CLOUD PDF Upload Failed: " + err.message);
    } finally {
      hideInfiCloudSaveProgress();
    }
  }

  // Builds a PDF blob for ONE history version only (not the whole board),
  // used when the user taps "Send to INFI-CLOUD" on a specific History item.
  async function buildSingleVersionPdfBlob(
    PdfConstructor,
    version,
    pdfScale,
    imgQuality,
  ) {
    const exportCanvas = document.createElement("canvas");
    const ctx = exportCanvas.getContext("2d", { alpha: false });
    const item = version.pageItem;
    let w = 1920;
    let h = 1080;

    if (item.type === "pdf" && pdfDoc) {
      const page = await pdfDoc.getPage(item.pdfPage);
      const viewport = page.getViewport({ scale: pdfScale });
      w = viewport.width;
      h = viewport.height;
      exportCanvas.width = w;
      exportCanvas.height = h;
      await page.render({ canvasContext: ctx, viewport }).promise;
      ctx.setTransform(1, 0, 0, 1, 0, 0);
    } else {
      exportCanvas.width = w;
      exportCanvas.height = h;
      await drawBlankBackgroundOnCanvasAsync(ctx, item, w, h);
    }

    drawStrokesForExport(ctx, version.annotations || [], w, h);

    const imageData = exportCanvas.toDataURL("image/jpeg", imgQuality);
    const orientation = w > h ? "landscape" : "portrait";
    const outputPdf = new PdfConstructor({
      orientation,
      unit: "pt",
      format: [w, h],
    });
    outputPdf.addImage(imageData, "JPEG", 0, 0, w, h);

    exportCanvas.width = 0;
    exportCanvas.height = 0;
    return outputPdf.output("blob");
  }

  // Sends a single History version's slide as a PDF to INFI-CLOUD.
  // Triggered by the "INFI-CLOUD" button on each history-item row.
  async function sendVersionPdfToInfiCloud(version) {
    showInfiCloudSaveProgress("Saving to INFI-CLOUD...", "Compressing PDF...");
    try {
      const target = await getBackupInfiCloudTarget();
      if (!target) {
        showStatusToast("INFI-CLOUD export failed: Missing credentials or access key");
        return;
      }

      updateSaveStatus("cloud_uploading");
      await new Promise((r) => setTimeout(r, 50));

      let PdfConstructor = window.jspdf?.jsPDF;
      if (!PdfConstructor) {
        await new Promise((resolve, reject) => {
          if (window.jspdf?.jsPDF) {
            resolve();
            return;
          }
          const script = document.createElement("script");
          script.src = "https://unpkg.com/jspdf@2.5.1/dist/jspdf.umd.min.js";
          script.onload = resolve;
          script.onerror = () =>
            reject(new Error("Failed to load jsPDF library."));
          document.head.appendChild(script);
        });
        PdfConstructor = window.jspdf?.jsPDF;
      }
      if (!PdfConstructor) return;

      let pdfScale = 1.2;
      let imgQuality = 0.75;

      let pdfBlob = null;
      const maxAttempts = 4;
      for (let attempt = 0; attempt < maxAttempts; attempt++) {
        showInfiCloudSaveProgress(
          "Saving to INFI-CLOUD...",
          attempt === 0
            ? "Compressing PDF..."
            : `Still over 15MB, compressing further (pass ${attempt + 1})...`,
        );
        await new Promise((r) => setTimeout(r, 30));

        pdfBlob = await buildSingleVersionPdfBlob(
          PdfConstructor,
          version,
          pdfScale,
          imgQuality,
        );
        if (!pdfBlob) break;
        if (pdfBlob.size <= INFI_CLOUD_MAX_BYTES || attempt === maxAttempts - 1)
          break;

        pdfScale = Math.max(0.4, pdfScale * 0.75);
        imgQuality = Math.max(0.25, imgQuality - 0.15);
      }

      if (!pdfBlob) return;

      const classroom = ClassroomOnboarding.getClassroom(
        ClassroomOnboarding.getActiveId(),
      );
      const cName = classroom ? classroom.classroomName : "Classroom";
      const filename = `INFI-BOARD_${cName.replace(/[^\w\-]+/g, "_")}_v${version.versionNumber}.pdf`;
      const sizeMB = (pdfBlob.size / (1024 * 1024)).toFixed(2);

      showInfiCloudSaveProgress(
        "Saving to INFI-CLOUD...",
        `Uploading (${sizeMB} MB)...`,
      );

      const formData = new FormData();
      if (target.chatId) formData.append("chat_id", target.chatId);
      formData.append("document", pdfBlob, filename);
      formData.append(
        "caption",
        `📝 History Save: v${version.versionNumber} - ${version.action}\nClassroom: ${cName}\nSize: ${sizeMB} MB`,
      );

      const cloudResp = await fetchInfiCloud(
        target.endpoint,
        {
          method: "POST",
          body: formData,
        },
        target.usesProxy,
      );

      if (cloudResp.ok) {
        console.log("[INFI-CLOUD] Version PDF sent successfully.");
        showStatusToast("Backup sent to INFI-CLOUD!");
        updateSaveStatus("cloud_done");
        setTimeout(() => updateSaveStatus("local_saved"), 5000);
      } else {
        console.error("[INFI-CLOUD] Version upload failed:", await cloudResp.text());
        updateSaveStatus("retry");
        showStatusToast("INFI-CLOUD upload failed!");
      }
    } catch (err) {
      console.error("[INFI-CLOUD] Error processing version upload:", err);
      updateSaveStatus("retry");
      showStatusToast("INFI-CLOUD upload failed!");
      appAlert("INFI-CLOUD PDF Upload Failed: " + err.message);
    } finally {
      hideInfiCloudSaveProgress();
    }
  }

  let _infiCloudUploadTimer = null;

  document.getElementById("saveCustomVersionBtn").onclick = async () => {
    const input = document.getElementById("customVersionNameInput");
    const name = input.value.trim();
    if (!name) return;
    const saveBtn = document.getElementById("saveCustomVersionBtn");
    if (saveBtn.disabled) return; // already saving, ignore repeat taps
    saveBtn.disabled = true;
    try {
      await flushAutoSaveNow();
      await saveClassSession({ silent: true, flushLocal: true });
      await saveSlideVersion(name, currentPageId(), { force: true });
      await flushLocalPersistenceNow();
      input.value = "";
      showStatusToast(
        "Version saved: " + name + ". Generating INFI-CLOUD backup...",
      );

      if (_infiCloudUploadTimer) clearTimeout(_infiCloudUploadTimer);
      await sendPdfToInfiCloud(name);
    } finally {
      saveBtn.disabled = false;
    }
  };

  document.getElementById("customVersionNameInput").onkeydown = async (e) => {
    if (e.key === "Enter") {
      document.getElementById("saveCustomVersionBtn").click();
    }
  };

  document.getElementById("clearHistoryBtn").onclick = async () => {
    const activeId = ClassroomOnboarding.getActiveId();
    const pageId = currentPageId();
    if (!activeId || !pageId) return;

    const ok = await appConfirm(
      "Clear history for this slide?",
      "INFI-BOARD",
      "Clear Slide History",
      "danger",
    );
    if (!ok) return;

    const docKey = `${activeId}_${pageId}`;
    const doc = {
      id: docKey,
      classroomId: activeId,
      pageId: pageId,
      versions: [],
    };
    await putHistoryDoc(doc);
    await flushLocalPersistenceNow();
    await saveInfiCloudRecord("history", doc, {
      classroomId: activeId,
      sessionId: sessionId || "",
      pageId,
    });
    renderHistoryPanel();
  };

  document.getElementById("previewExitBtn").onclick = () => {
    exitPreviewMode();
  };

  document.getElementById("previewRestoreBtn").onclick = async () => {
    if (!isPreviewMode || previewingVersionNum === null) return;
    const docKey = `${ClassroomOnboarding.getActiveId()}_${currentPageId()}`;
    const doc = await getHistoryDoc(docKey);
    if (doc && doc.versions) {
      restoreSlideVersion(previewingVersionNum, doc.versions);
    }
  };

  async function exportAnnotatedPDF() {
    if (!pageItems.length) {
      await appAlert("Export failed. Please try again.");
      setStatus("Export failed");
      return;
    }

    setStatus("Saving session before export...");
    try {
      await flushAutoSaveNow();
      await saveClassSession({ silent: true, flushLocal: true });
      await saveSlideVersion("PDF exported");
      await flushLocalPersistenceNow();
    } catch (e) {
      console.error("Save before export failed", e);
    }

    const progressOverlay = document.getElementById("exportProgressOverlay");
    const progressTitle = document.getElementById("exportProgressTitle");
    const progressDetail = document.getElementById("exportProgressDetail");
    if (progressOverlay) {
      progressOverlay.classList.remove("hidden");
      progressTitle.textContent = "Preparing PDF...";
      progressDetail.textContent = "Starting annotation flattening...";
    }

    setStatus("Exporting annotated PDF...");

    try {
      // Ensure jsPDF is loaded (may fail on first cold load, retry once)
      let PdfConstructor = window.jspdf?.jsPDF;
      if (!PdfConstructor) {
        try {
          await new Promise((resolve, reject) => {
            if (window.jspdf?.jsPDF) {
              resolve();
              return;
            }
            const script = document.createElement("script");
            script.src = "https://unpkg.com/jspdf@2.5.1/dist/jspdf.umd.min.js";
            script.onload = resolve;
            script.onerror = () =>
              reject(
                new Error(
                  "Failed to load jsPDF library. Check your internet connection.",
                ),
              );
            document.head.appendChild(script);
          });
          PdfConstructor = window.jspdf?.jsPDF;
        } catch (loadErr) {
          console.error("jsPDF load error:", loadErr);
        }
      }
      if (!PdfConstructor) {
        if (progressOverlay) progressOverlay.classList.add("hidden");
        await appAlert(
          "PDF Export failed: the export library could not be loaded.\n\nIt is fetched from the internet, so check your connection and try again.",
        );
        setStatus("Export failed - library unavailable");
        return;
      }

      let outputPdf = null;
      const exportCanvas = document.createElement("canvas");
      const ctx = exportCanvas.getContext("2d", { alpha: false });
      const pdfScale = isPerfMode() ? 1.35 : 2.1;

      for (let i = 0; i < pageItems.length; i++) {
        if (progressDetail) {
          progressTitle.textContent = `Exporting classroom...`;
          progressDetail.textContent = `Rendering slide ${i + 1} of ${pageItems.length}...`;
        }

        const item = pageItems[i];

        let w = 1920;
        let h = 1080;

        if (item.type === "pdf" && pdfDoc) {
          const page = await pdfDoc.getPage(item.pdfPage);
          const viewport = page.getViewport({ scale: pdfScale });
          w = viewport.width;
          h = viewport.height;
          exportCanvas.width = w;
          exportCanvas.height = h;

          await page.render({ canvasContext: ctx, viewport }).promise;
          ctx.setTransform(1, 0, 0, 1, 0, 0);
        } else {
          exportCanvas.width = w;
          exportCanvas.height = h;
          await drawBlankBackgroundOnCanvasAsync(ctx, item, w, h);
        }

        drawStrokesForExport(ctx, annotations[item.id] || [], w, h);

        const imageType = isPerfMode() ? "JPEG" : "PNG";
        const imageData = isPerfMode()
          ? exportCanvas.toDataURL("image/jpeg", 0.86)
          : exportCanvas.toDataURL("image/png");
        const orientation = w > h ? "landscape" : "portrait";

        if (!outputPdf) {
          outputPdf = new PdfConstructor({
            orientation,
            unit: "pt",
            format: [w, h],
          });
        } else {
          outputPdf.addPage([w, h], orientation);
        }

        outputPdf.addImage(imageData, imageType, 0, 0, w, h);
        ctx.clearRect(0, 0, w, h);
        if (isPerfMode())
          await new Promise((resolve) => setTimeout(resolve, 0));
      }
      exportCanvas.width = 0;
      exportCanvas.height = 0;

      if (progressDetail) {
        progressTitle.textContent = "Export complete";
        progressDetail.textContent = "Downloading PDF file...";
      }

      const classroom = ClassroomOnboarding.getClassroom(
        ClassroomOnboarding.getActiveId(),
      );
      const cName = classroom ? classroom.classroomName : safeClassName();
      const now = new Date();
      const datePart =
        now.getFullYear() +
        "-" +
        String(now.getMonth() + 1).padStart(2, "0") +
        "-" +
        String(now.getDate()).padStart(2, "0");
      const timePart =
        String(now.getHours()).padStart(2, "0") +
        "-" +
        String(now.getMinutes()).padStart(2, "0");
      const fileName =
        "INFI-BOARD_" +
        cName.replace(/[^\w\-]+/g, "_") +
        "_Notes_" +
        datePart +
        "_" +
        timePart +
        ".pdf";

      outputPdf.save(fileName);

      setTimeout(() => {
        if (progressOverlay) progressOverlay.classList.add("hidden");
        if (typeof showStatusToast === "function") {
          showStatusToast("PDF exported successfully");
        }
        setStatus("PDF exported successfully");
      }, 600);
    } catch (err) {
      console.error("PDF Export error", err);
      if (progressOverlay) progressOverlay.classList.add("hidden");
      await appAlert("Export failed. Please try again.");
      setStatus("Export failed");
    }
  }

  const exportPdfDockBtn = document.getElementById("exportPdfDockBtn");
  if (exportPdfDockBtn) exportPdfDockBtn.onclick = exportAnnotatedPDF;
  if (document.getElementById("exportPdfBtn"))
    document.getElementById("exportPdfBtn").onclick = exportAnnotatedPDF;

  startSaveStatusTicker();
  window.addEventListener("online", () =>
    updateSaveStatus(pageItems.length ? "local_saved" : "INFI-CLOUD_direct"),
  );
  window.addEventListener("offline", () => updateSaveStatus("offline"));

  // Debounce window resize to avoid triggering repeated PDF re-renders
  // (important on touch/smart-board panels where virtual keyboard causes resize events)
  let _resizeTimer = null;
  function scheduleResizeRender() {
    clearTimeout(_resizeTimer);
    const delay = isPerfMode() ? 300 : 220;
    _resizeTimer = setTimeout(() => {
      _resizeTimer = null;
      if (currentItem()) renderCurrentPage();
    }, delay);
  }
  window.addEventListener("resize", scheduleResizeRender);

  window.addEventListener("beforeunload", () => {
    if (pageItems.length || sessionId) {
      saveSessionBeforeUnload();
      flushAutoSaveNow();
      saveClassSession({
        silent: true,
        skipInfiCloudSave: true,
        localOnly: true,
      });
    }
  });

  window.addEventListener("pagehide", () => {
    if (pageItems.length || sessionId) {
      saveSessionBeforeUnload();
      flushAutoSaveNow();
      saveClassSession({
        silent: true,
        skipInfiCloudSave: true,
        localOnly: true,
      });
    }
  });

  // =============================================
  // AI Integration Channel
  // =============================================
  const aiChannel = new BroadcastChannel("infi_board_ai_actions");
  aiChannel.onmessage = async (e) => {
    const wrapLine = (str, maxLen = 50) => {
      if (!str) return "";
      return str
        .split("\n")
        .map((line) => {
          if (line.length <= maxLen) return line;
          const words = line.split(" ");
          const res = [];
          let curr = "";
          for (const w of words) {
            if ((curr + (curr ? " " : "") + w).length <= maxLen) {
              curr += (curr ? " " : "") + w;
            } else {
              if (curr) res.push(curr);
              let word = w;
              while (word.length > maxLen) {
                res.push(word.slice(0, maxLen));
                word = word.slice(maxLen);
              }
              curr = word;
            }
          }
          if (curr) res.push(curr);
          return res.join("\n");
        })
        .join("\n");
    };

    if (e.data.action === "add_full_quiz") {
      for (const item of e.data.data) {
        await addBlankPage("red");
        const slideText = wrapLine(item.text, 50);
        const textStroke = {
          id: createId("text"),
          kind: "text",
          text: slideText,
          x: 0.06,
          y: 0.12,
          sizeRatio: 0.024,
          color: "#ffffff",
          strokeColor: "transparent",
          rotation: 0,
          opacity: 1,
          locked: false,
        };
        pageStrokes().push(textStroke);
        pushEditHistory(
          [{ id: textStroke.id, stroke: null }],
          "Quiz slide added",
        );
      }
      strokesBaseValid = false;
      drawAnnotations();
      renderThumbnailsSoon();
      autoSaveLight("Quiz deck added");
      if (typeof showStatusToast === "function")
        showStatusToast("Full Quiz Deck added from AI!");
    } else if (e.data.action === "add_text_to_board") {
      const rawText = e.data.text;
      const slideText = wrapLine(rawText, 50);

      const countLines = (str) => {
        if (!str) return 0;
        return str.split("\n").length;
      };

      const chunks = [];
      const lines = slideText.split("\n");
      let currentChunk = [];
      let currentCount = 0;

      for (const line of lines) {
        if (currentCount + 1 > 20 && currentChunk.length > 0) {
          chunks.push(currentChunk.join("\n"));
          currentChunk = [];
          currentCount = 0;
        }
        currentChunk.push(line);
        currentCount += 1;
      }
      if (currentChunk.length > 0) chunks.push(currentChunk.join("\n"));

      if (!pageItems.length) {
        await addBlankPage("default");
      }

      for (let i = 0; i < chunks.length; i++) {
        const chunkText = chunks[i];
        const chunkLineCount = countLines(chunkText);

        const existingTextStrokes = pageStrokes().filter(
          (s) => s && s.kind === "text" && s.text,
        );
        const existingLineCount = existingTextStrokes.reduce(
          (acc, s) => acc + countLines(s.text),
          0,
        );

        if (
          existingLineCount > 0 &&
          (existingLineCount + chunkLineCount > 22 || i > 0)
        ) {
          if (currentIndex + 1 < pageItems.length) {
            await goToPage(currentIndex + 1);
          } else {
            await addBlankPage("default");
          }
        }

        const textColor = "#ffffff";
        const textStroke = {
          id: createId("text"),
          kind: "text",
          text: chunkText,
          x: 0.06,
          y: 0.12,
          sizeRatio: 0.023,
          color: textColor,
          strokeColor: "transparent",
          rotation: 0,
          opacity: 1,
          locked: false,
        };

        pageStrokes().push(textStroke);
        pushEditHistory([{ id: textStroke.id, stroke: null }], "AI text added");
      }

      strokesBaseValid = false;
      drawAnnotations();
      renderThumbnailsSoon();
      autoSaveLight("AI text added");
      if (typeof showStatusToast === "function")
        showStatusToast("Content added to Board!");
    }
  };

  // =============================================
  // Full Screen / Teaching Mode System
  // =============================================

  function showStatusToast(message) {
    let toast = document.getElementById("fsStatusToast");
    if (!toast) {
      toast = document.createElement("div");
      toast.id = "fsStatusToast";
      toast.className = "fs-status-toast";
      document.body.appendChild(toast);
    }
    toast.textContent = message;
    toast.classList.remove("hide");
    toast.classList.add("show");

    if (toast.timeoutId) clearTimeout(toast.timeoutId);

    toast.timeoutId = setTimeout(() => {
      toast.classList.remove("show");
      toast.classList.add("hide");
    }, 3000);
  }

  let cssFullscreenFallback = false;

  function getFullscreenElement() {
    return (
      document.fullscreenElement ||
      document.webkitFullscreenElement ||
      document.msFullscreenElement ||
      null
    );
  }

  async function requestNativeFullscreen(element) {
    if (element.requestFullscreen) return element.requestFullscreen();
    if (element.webkitRequestFullscreen)
      return element.webkitRequestFullscreen();
    if (element.msRequestFullscreen) return element.msRequestFullscreen();
    throw new Error("Fullscreen API unavailable");
  }

  async function exitNativeFullscreen() {
    if (document.exitFullscreen) return document.exitFullscreen();
    if (document.webkitExitFullscreen) return document.webkitExitFullscreen();
    if (document.msExitFullscreen) return document.msExitFullscreen();
  }

  // Guards against re-entrant calls: if the button (or dblclick, or a
  // keyboard shortcut) fires again while a fullscreen request/exit is
  // still in flight, ignore it instead of racing the browser's async
  // fullscreen transition. This is what previously let two overlapping
  // toggles desynchronize the fullscreen state from the toolbar layout.
  let isFullscreenChanging = false;

  async function toggleFullscreen() {
    if (isFullscreenChanging) return;
    isFullscreenChanging = true;
    try {
      const isFS = !!getFullscreenElement() || cssFullscreenFallback;
      if (!isFS) {
        const element = document.documentElement;
        try {
          if (
            document.fullscreenEnabled === false &&
            !element.webkitRequestFullscreen &&
            !element.msRequestFullscreen
          ) {
            throw new Error("Fullscreen permission denied");
          }
          await requestNativeFullscreen(element);
          cssFullscreenFallback = false;
        } catch (error) {
          // No native Fullscreen API support (e.g. some Android/smart-panel
          // browsers) — fall back to a CSS-only fullscreen layout instead
          // of leaving the button unresponsive.
          cssFullscreenFallback = true;
          updateFullscreenUI(true, "Teaching layout enabled");
          if (currentItem()) renderCurrentPage();
          setStatus("Fullscreen unavailable; teaching layout enabled");
        }
      } else {
        // Fullscreen is permanent in this build: pressing Esc / double-clicking
        // only re-asserts the borderless layout instead of leaving it.
        applyPermanentFullscreenLayout();
      }
    } finally {
      // Real fullscreen transitions resolve asynchronously via the
      // fullscreenchange event (handleFullscreenChange), which is what
      // actually applies the fullscreen-active class and lays out the
      // toolbar — never guessed here on click. This just clears the
      // re-entrancy guard and gives the toolbar one more safety pass.
      setTimeout(() => {
        isFullscreenChanging = false;
        if (typeof scheduleBottomDockReset === "function")
          scheduleBottomDockReset();
      }, 250);
    }
  }

  function updateFullscreenUI(isActive, toastMessage = "") {
    const fsBtn = document.getElementById("fullscreenBtn");
    const exitBtn = document.getElementById("exitFullscreenBtn");

    if (isActive) {
      if (appEl) appEl.classList.add("fullscreen-active");
      document.body.classList.add("fullscreen-active");
      if (fsBtn) {
        fsBtn.classList.add("fs-active");
        fsBtn.title = "Exit Full Screen";
        fsBtn.setAttribute("aria-label", "Exit Full Screen");
        fsBtn.innerHTML = '<i data-lucide="minimize"></i>';
      }
      if (exitBtn) exitBtn.classList.remove("hidden");
      showStatusToast(toastMessage || "Full screen mode enabled");
    } else {
      if (appEl) appEl.classList.remove("fullscreen-active");
      document.body.classList.remove("fullscreen-active");
      if (fsBtn) {
        fsBtn.classList.remove("fs-active");
        fsBtn.title = "Full Screen";
        fsBtn.setAttribute("aria-label", "Full Screen");
        fsBtn.innerHTML = '<i data-lucide="maximize"></i>';
      }
      if (exitBtn) exitBtn.classList.add("hidden");
      showStatusToast("Full screen mode disabled");
    }

    // Re-create icons inside fullscreen toggle buttons
    if (typeof lucide !== "undefined" && lucide.createIcons) {
      lucide.createIcons();
    }
  }

  // Set up listeners for fullscreen state changes.
  // This only runs in response to the browser's real fullscreenchange
  // event (or the CSS fallback path above) — never guessed on click —
  // so the toolbar layout is always applied after the state actually
  // changes, not before.
  function handleFullscreenChange() {
    // Permanent borderless mode: keep the fullscreen layout whatever the
    // native fullscreen state is.
    const isActive = true;
    applyPermanentFullscreenLayout();
    if (isActive) cssFullscreenFallback = false;
    updateFullscreenUI(isActive);
    // Snap the current zoom back into range if it's outside what's
    // allowed in the mode we just entered (e.g. was zoomed to 300% in
    // normal mode, then switched to fullscreen where max is 160%).
    const clamped = clampZoom(zoom);
    if (clamped !== zoom) zoom = clamped;
    // Re-render to adapt size/aspect ratio
    if (currentItem()) renderCurrentPage();
    if (typeof scheduleBottomDockReset === "function")
      scheduleBottomDockReset();
  }

  document.addEventListener("fullscreenchange", handleFullscreenChange);
  document.addEventListener("webkitfullscreenchange", handleFullscreenChange);
  document.addEventListener("MSFullscreenChange", handleFullscreenChange);

  // Toggle click handlers
  if (document.getElementById("fullscreenBtn"))
    document.getElementById("fullscreenBtn").onclick = toggleFullscreen;
  const legacyExitFsBtn = document.getElementById("exitFullscreenBtn");
  if (legacyExitFsBtn) legacyExitFsBtn.onclick = toggleFullscreen;

  // Double-click toggle support on viewer background (excluding drawing events)
  viewer.addEventListener("dblclick", (e) => {
    if (e.target === viewer || e.target === pdfCanvas) {
      toggleFullscreen();
    }
  });
  boot();
})().catch((error) => {
  console.error("INFI-BOARD startup failed", error);
  const ob = document.getElementById("classroomOnboarding");
  if (ob) {
    ob.classList.add("co-hidden", "hidden");
    ob.style.display = "none";
  }
  const appEl = document.querySelector(".app");
  if (appEl) {
    appEl.classList.remove("co-locked", "hidden");
    appEl.style.display = "";
  }
  const stageEl = document.getElementById("stage");
  if (stageEl) stageEl.classList.remove("hidden");
  const status = document.getElementById("status");
  if (status) status.textContent = "Startup failed";
});

// Safety auto-fallback: Ensure app is never blank
function ensureAppNeverBlank() {
  const ob = document.getElementById("classroomOnboarding");
  if (ob && !ob.children.length) {
    ob.classList.add("co-hidden", "hidden");
    ob.style.display = "none";
  }
  const appEl = document.querySelector(".app");
  if (appEl) {
    appEl.classList.remove("co-locked", "hidden");
    appEl.style.display = "";
  }
  const stageEl = document.getElementById("stage");
  if (stageEl) stageEl.classList.remove("hidden");
}

ensureAppNeverBlank();
if (document.readyState === "loading") {
  document.addEventListener("DOMContentLoaded", ensureAppNeverBlank);
}
setTimeout(ensureAppNeverBlank, 100);
setTimeout(ensureAppNeverBlank, 500);
