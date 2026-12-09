(function () {
  "use strict";

  const STORAGE_KEY = "apk_notify_subscribed_apps_v1";
  const appListEl = document.getElementById("appList");
  const lastUpdatedEl = document.getElementById("lastUpdated");
  const notifyToastEl = document.getElementById("notifyToast");

  let pushConfig = { workerUrl: "", vapidPublicKey: "" };
  let subscribedApps = new Set(loadStoredApps());
  let toastTimer = null;
  let renderedButtons = new Map();

  function loadStoredApps() {
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      const parsed = raw ? JSON.parse(raw) : [];
      return Array.isArray(parsed) ? parsed.map(String) : [];
    } catch (_) {
      return [];
    }
  }

  function saveStoredApps() {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(Array.from(subscribedApps)));
    } catch (_) {}
  }

  function showToast(message, kind, autoHideMs) {
    if (toastTimer) {
      clearTimeout(toastTimer);
      toastTimer = null;
    }
    notifyToastEl.textContent = message;
    notifyToastEl.className = "notify-toast" + (kind ? " is-" + kind : "");
    notifyToastEl.hidden = false;

    if (autoHideMs !== 0) {
      toastTimer = setTimeout(function () {
        notifyToastEl.hidden = true;
      }, autoHideMs || 4500);
    }
  }

  function formatBytes(bytes) {
    if (typeof bytes !== "number" || bytes <= 0) return "";
    const units = ["B", "KB", "MB", "GB"];
    let size = bytes;
    let unitIndex = 0;
    while (size >= 1024 && unitIndex < units.length - 1) {
      size /= 1024;
      unitIndex++;
    }
    return size.toFixed(unitIndex === 0 ? 0 : 1) + " " + units[unitIndex];
  }

  function formatDate(isoString) {
    if (!isoString) return "";
    const date = new Date(isoString);
    if (Number.isNaN(date.getTime())) return "";
    return new Intl.DateTimeFormat("tr-TR", {
      day: "numeric",
      month: "short",
      year: "numeric",
      hour: "2-digit",
      minute: "2-digit"
    }).format(date);
  }

  function formatVersion(version) {
    if (!version) return "";
    const clean = String(version).trim();
    if (!clean) return "";
    return clean.toLowerCase().startsWith("v") ? clean : "v" + clean;
  }

  function urlBase64ToUint8Array(base64String) {
    const padding = "=".repeat((4 - (base64String.length % 4)) % 4);
    const base64 = (base64String + padding).replace(/-/g, "+").replace(/_/g, "/");
    const rawData = window.atob(base64);
    const output = new Uint8Array(rawData.length);
    for (let i = 0; i < rawData.length; i++) {
      output[i] = rawData.charCodeAt(i);
    }
    return output;
  }

  function arrayBuffersEqual(bufA, bufB) {
    if (!bufA || !bufB) return false;
    const a = new Uint8Array(bufA);
    const b = new Uint8Array(bufB);
    if (a.length !== b.length) return false;
    for (let i = 0; i < a.length; i++) {
      if (a[i] !== b[i]) return false;
    }
    return true;
  }

  function isIosNonStandalone() {
    const ua = navigator.userAgent || "";
    const isIos = /iPad|iPhone|iPod/.test(ua) || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
    const isStandalone = window.matchMedia && window.matchMedia("(display-mode: standalone)").matches || window.navigator.standalone === true;
    return isIos && !isStandalone;
  }

  function isPushConfigured() {
    return Boolean(pushConfig && pushConfig.workerUrl && pushConfig.vapidPublicKey);
  }

  function createDownloadIcon(size) {
    const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    svg.setAttribute("width", String(size));
    svg.setAttribute("height", String(size));
    svg.setAttribute("viewBox", "0 0 24 24");
    svg.setAttribute("fill", "none");
    svg.setAttribute("stroke", "currentColor");
    svg.setAttribute("stroke-width", "2");
    svg.setAttribute("stroke-linecap", "round");
    svg.setAttribute("stroke-linejoin", "round");
    svg.setAttribute("aria-hidden", "true");

    const path = document.createElementNS("http://www.w3.org/2000/svg", "path");
    path.setAttribute("d", "M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4");
    const poly = document.createElementNS("http://www.w3.org/2000/svg", "polyline");
    poly.setAttribute("points", "7 10 12 15 17 10");
    const line = document.createElementNS("http://www.w3.org/2000/svg", "line");
    line.setAttribute("x1", "12");
    line.setAttribute("y1", "15");
    line.setAttribute("x2", "12");
    line.setAttribute("y2", "3");

    svg.appendChild(path);
    svg.appendChild(poly);
    svg.appendChild(line);
    return svg;
  }

  function createBellIcon(filled) {
    const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    svg.setAttribute("width", "15");
    svg.setAttribute("height", "15");
    svg.setAttribute("viewBox", "0 0 24 24");
    svg.setAttribute("fill", filled ? "currentColor" : "none");
    svg.setAttribute("stroke", "currentColor");
    svg.setAttribute("stroke-width", "2");
    svg.setAttribute("stroke-linecap", "round");
    svg.setAttribute("stroke-linejoin", "round");
    svg.setAttribute("aria-hidden", "true");

    const bell = document.createElementNS("http://www.w3.org/2000/svg", "path");
    bell.setAttribute("d", "M18 8A6 6 0 0 0 6 8c0 7-3 9-3 9h18s-3-2-3-9");
    const clapper = document.createElementNS("http://www.w3.org/2000/svg", "path");
    clapper.setAttribute("d", "M13.73 21a2 2 0 0 1-3.46 0");

    svg.appendChild(bell);
    svg.appendChild(clapper);
    return svg;
  }

  function updateNotifyButtonState(btn, appId, loading) {
    const active = subscribedApps.has(appId);
    btn.disabled = Boolean(loading);
    btn.classList.toggle("is-active", active);
    btn.setAttribute("aria-pressed", active ? "true" : "false");
    btn.innerHTML = "";
    btn.appendChild(createBellIcon(active));
    const span = document.createElement("span");
    span.textContent = loading ? "Bekleyin..." : (active ? "Bildirim Açık" : "Bildirim Aç");
    btn.appendChild(span);
  }

  function refreshAllButtons() {
    renderedButtons.forEach(function (btn, appId) {
      updateNotifyButtonState(btn, appId, false);
    });
  }

  async function ensurePushSubscription() {
    const reg = await navigator.serviceWorker.register("./sw.js", { scope: "./" });
    await navigator.serviceWorker.ready;

    const appServerKey = urlBase64ToUint8Array(pushConfig.vapidPublicKey);
    let sub = await reg.pushManager.getSubscription();

    if (sub && sub.options && sub.options.applicationServerKey) {
      if (!arrayBuffersEqual(sub.options.applicationServerKey, appServerKey.buffer)) {
        await sub.unsubscribe();
        sub = null;
      }
    }

    if (!sub) {
      sub = await reg.pushManager.subscribe({
        userVisibleOnly: true,
        applicationServerKey: appServerKey
      });
    }

    return sub;
  }

  async function syncSubscriptionWithServer() {
    if (!isPushConfigured() || !("serviceWorker" in navigator) || !("PushManager" in window)) {
      return;
    }
    try {
      const reg = await navigator.serviceWorker.getRegistration("./");
      if (!reg) return;
      const sub = await reg.pushManager.getSubscription();
      if (!sub) {
        if (subscribedApps.size > 0) {
          subscribedApps.clear();
          saveStoredApps();
          refreshAllButtons();
        }
        return;
      }
      const workerBase = pushConfig.workerUrl.replace(/\/+$/, "");
      const res = await fetch(workerBase + "/status", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ endpoint: sub.endpoint })
      });
      if (!res.ok) return;
      const data = await res.json();
      if (data && Array.isArray(data.apps)) {
        subscribedApps = new Set(data.apps);
        saveStoredApps();
        refreshAllButtons();
      }
    } catch (_) {}
  }

  async function toggleAppNotification(app, btn) {
    if (!isPushConfigured()) {
      showToast("Bildirim sistemi henüz aktif edilmedi (yönetim panelinden Cloudflare ayarını tamamlayın).", "warn", 6000);
      return;
    }

    if (isIosNonStandalone()) {
      showToast("iPhone'da bildirim almak için önce Safari'de Paylaş → Ana Ekrana Ekle yapıp siteyi ana ekrandan açın.", "warn", 8000);
      return;
    }

    if (!("serviceWorker" in navigator) || !("PushManager" in window) || !("Notification" in window)) {
      showToast("Bu tarayıcı anlık bildirimleri desteklemiyor. Android Chrome veya güncel bir tarayıcı kullanın.", "warn", 6000);
      return;
    }

    const appId = app.id;
    const appName = app.name || "Uygulama";
    const turningOn = !subscribedApps.has(appId);

    updateNotifyButtonState(btn, appId, true);

    try {
      if (turningOn) {
        let perm = Notification.permission;
        if (perm === "default") {
          perm = await Notification.requestPermission();
        }
        if (perm !== "granted") {
          showToast(
            "Bildirim izni verilmedi. Tarayıcı adres çubuğundaki kilit/ayar simgesinden bildirim iznini açabilirsiniz.",
            "warn",
            7000
          );
          updateNotifyButtonState(btn, appId, false);
          return;
        }
      }

      const nextSet = new Set(subscribedApps);
      if (turningOn) {
        nextSet.add(appId);
      } else {
        nextSet.delete(appId);
      }

      const sub = await ensurePushSubscription();
      const workerBase = pushConfig.workerUrl.replace(/\/+$/, "");
      const res = await fetch(workerBase + "/subscribe", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          subscription: sub.toJSON(),
          apps: Array.from(nextSet)
        })
      });

      const data = await res.json().catch(function () { return {}; });
      if (!res.ok) {
        throw new Error(data.error || "Bildirim ayarı kaydedilemedi (HTTP " + res.status + ").");
      }

      subscribedApps = new Set(Array.isArray(data.apps) ? data.apps : Array.from(nextSet));
      saveStoredApps();

      if (subscribedApps.size === 0) {
        try {
          await sub.unsubscribe();
        } catch (_) {}
      }

      updateNotifyButtonState(btn, appId, false);
      if (turningOn) {
        showToast(appName + " bildirimleri açıldı! Yeni APK yüklendiğinde haber alacaksınız.", "success", 4500);
      } else {
        showToast(appName + " bildirimleri kapatıldı.", "", 3500);
      }
    } catch (err) {
      updateNotifyButtonState(btn, appId, false);
      showToast("Bildirim ayarlanamadı: " + (err && err.message ? err.message : "Bağlantı hatası"), "warn", 6500);
    }
  }

  function createReleaseBadges(release) {
    const wrap = document.createElement("div");
    wrap.className = "badges";

    const typeBadge = document.createElement("span");
    const isRelease = release.buildType === "release";
    typeBadge.className = "badge " + (isRelease ? "badge-release" : "badge-debug");
    typeBadge.textContent = isRelease ? "Release" : "Debug";
    wrap.appendChild(typeBadge);

    if (isRelease && release.version) {
      const verBadge = document.createElement("span");
      verBadge.className = "badge badge-version";
      verBadge.textContent = formatVersion(release.version);
      wrap.appendChild(verBadge);
    }

    return wrap;
  }

  function buildMetaLine(release) {
    const parts = [];
    const sizeText = formatBytes(release.sizeBytes);
    if (sizeText) parts.push(sizeText);
    const dateText = formatDate(release.uploadedAt);
    if (dateText) parts.push(dateText);
    return parts.join(" • ");
  }

  function resolveDownloadHref(filePath) {
    const clean = String(filePath || "").replace(/^\/+/, "");
    return "./" + clean.split("/").map(encodeURIComponent).join("/");
  }

  function createReleaseNotesBlock(notesText, compact) {
    if (!notesText || !String(notesText).trim()) return null;
    const lines = String(notesText)
      .split(/\r?\n/)
      .map(function (ln) { return ln.trim(); })
      .filter(Boolean);
    if (!lines.length) return null;

    const wrap = document.createElement("div");
    wrap.className = compact ? "history-notes" : "release-notes";

    if (!compact) {
      const heading = document.createElement("div");
      heading.className = "release-notes-title";
      heading.textContent = "Sürüm Notları";
      wrap.appendChild(heading);
    }

    const bulletPattern = /^[-*•]\s+/;
    const hasBullets = lines.some(function (ln) { return bulletPattern.test(ln); });

    if (lines.length > 1 || hasBullets) {
      const ul = document.createElement("ul");
      ul.className = "release-notes-list";
      lines.forEach(function (ln) {
        const li = document.createElement("li");
        li.textContent = ln.replace(bulletPattern, "");
        ul.appendChild(li);
      });
      wrap.appendChild(ul);
    } else {
      const p = document.createElement("p");
      p.className = "release-notes-text";
      p.textContent = lines[0];
      wrap.appendChild(p);
    }

    return wrap;
  }

  function renderAppCard(app) {
    const card = document.createElement("article");
    card.className = "app-card";

    const header = document.createElement("div");
    header.className = "app-header";

    const titleGroup = document.createElement("div");
    titleGroup.className = "app-title-group";

    const title = document.createElement("h2");
    title.className = "app-title";
    title.textContent = app.name || "İsimsiz Uygulama";
    titleGroup.appendChild(title);

    const releases = Array.isArray(app.releases) ? app.releases : [];
    if (releases.length > 0) {
      titleGroup.appendChild(createReleaseBadges(releases[0]));
    }
    header.appendChild(titleGroup);

    const notifyBtn = document.createElement("button");
    notifyBtn.type = "button";
    notifyBtn.className = "notify-btn";
    notifyBtn.title = (app.name || "Bu uygulama") + " için yeni APK bildirimlerini aç/kapat";
    updateNotifyButtonState(notifyBtn, app.id, false);
    notifyBtn.addEventListener("click", function () {
      toggleAppNotification(app, notifyBtn);
    });
    renderedButtons.set(app.id, notifyBtn);
    header.appendChild(notifyBtn);

    card.appendChild(header);

    if (app.description && app.description.trim()) {
      const desc = document.createElement("p");
      desc.className = "app-description";
      desc.textContent = app.description.trim();
      card.appendChild(desc);
    }

    if (releases.length === 0) {
      const empty = document.createElement("div");
      empty.className = "empty-release";
      empty.textContent = "Henüz APK dosyası eklenmedi.";
      card.appendChild(empty);
      return card;
    }

    const latest = releases[0];
    const latestBox = document.createElement("div");
    latestBox.className = "latest-box";

    const latestInfo = document.createElement("div");
    latestInfo.className = "latest-info";

    const latestLabel = document.createElement("div");
    latestLabel.className = "latest-label";
    latestLabel.textContent = "Güncel Sürüm";
    latestInfo.appendChild(latestLabel);

    const fileNameEl = document.createElement("div");
    fileNameEl.className = "file-name";
    fileNameEl.textContent = latest.fileName || "uygulama.apk";
    latestInfo.appendChild(fileNameEl);

    const metaText = buildMetaLine(latest);
    if (metaText) {
      const metaEl = document.createElement("div");
      metaEl.className = "release-meta";
      metaEl.textContent = metaText;
      latestInfo.appendChild(metaEl);
    }

    const dlBtn = document.createElement("a");
    dlBtn.className = "download-btn";
    dlBtn.href = resolveDownloadHref(latest.filePath);
    dlBtn.setAttribute("download", latest.fileName || "app.apk");
    dlBtn.appendChild(createDownloadIcon(18));
    const btnLabel = document.createElement("span");
    btnLabel.textContent = "APK İndir";
    dlBtn.appendChild(btnLabel);

    latestBox.appendChild(latestInfo);
    latestBox.appendChild(dlBtn);
    card.appendChild(latestBox);

    const latestNotesEl = createReleaseNotesBlock(latest.notes, false);
    if (latestNotesEl) {
      card.appendChild(latestNotesEl);
    }

    if (releases.length > 1) {
      const older = releases.slice(1);
      const details = document.createElement("details");
      details.className = "history-details";

      const summary = document.createElement("summary");
      summary.className = "history-summary";
      summary.textContent = "Eski Sürümler (" + older.length + ")";
      details.appendChild(summary);

      const list = document.createElement("ul");
      list.className = "history-list";

      older.forEach(function (rel) {
        const item = document.createElement("li");
        item.className = "history-item";

        const topRow = document.createElement("div");
        topRow.className = "history-item-top";

        const info = document.createElement("div");
        info.className = "history-item-info";
        info.appendChild(createReleaseBadges(rel));

        const relMeta = document.createElement("div");
        relMeta.className = "release-meta";
        const parts = [];
        if (rel.fileName) parts.push(rel.fileName);
        const m = buildMetaLine(rel);
        if (m) parts.push(m);
        relMeta.textContent = parts.join(" • ");
        info.appendChild(relMeta);

        const link = document.createElement("a");
        link.className = "history-download";
        link.href = resolveDownloadHref(rel.filePath);
        link.setAttribute("download", rel.fileName || "app.apk");
        link.appendChild(createDownloadIcon(15));
        const linkText = document.createElement("span");
        linkText.textContent = "İndir";
        link.appendChild(linkText);

        topRow.appendChild(info);
        topRow.appendChild(link);
        item.appendChild(topRow);

        const histNotesEl = createReleaseNotesBlock(rel.notes, true);
        if (histNotesEl) {
          item.appendChild(histNotesEl);
        }

        list.appendChild(item);
      });

      details.appendChild(list);
      card.appendChild(details);
    }

    return card;
  }

  async function loadPushConfig() {
    try {
      const res = await fetch("./data/push-config.json?t=" + Date.now(), { cache: "no-store" });
      if (!res.ok) return;
      const cfg = await res.json();
      if (cfg && typeof cfg === "object") {
        pushConfig = {
          workerUrl: String(cfg.workerUrl || "").trim(),
          vapidPublicKey: String(cfg.vapidPublicKey || "").trim()
        };
      }
    } catch (_) {}
  }

  async function loadApps() {
    try {
      const results = await Promise.all([
        fetch("./data/apps.json?t=" + Date.now(), { cache: "no-store" }),
        loadPushConfig()
      ]);
      const res = results[0];
      if (!res.ok) {
        throw new Error("HTTP " + res.status);
      }
      const data = await res.json();
      const apps = Array.isArray(data.apps) ? data.apps : [];

      if (data.updatedAt) {
        const formatted = formatDate(data.updatedAt);
        if (formatted) {
          lastUpdatedEl.textContent = "Son güncelleme: " + formatted;
          lastUpdatedEl.hidden = false;
        }
      }

      renderedButtons = new Map();
      appListEl.innerHTML = "";

      if (apps.length === 0) {
        const empty = document.createElement("div");
        empty.className = "state-box";
        empty.textContent = "Henüz yayınlanmış uygulama yok.";
        appListEl.appendChild(empty);
        return;
      }

      apps.forEach(function (app) {
        appListEl.appendChild(renderAppCard(app));
      });

      syncSubscriptionWithServer();
    } catch (err) {
      appListEl.innerHTML = "";
      const box = document.createElement("div");
      box.className = "state-box";
      if (window.location.protocol === "file:") {
        box.textContent =
          "Yerel dosya (file://) üzerinden veri yüklenemez. Siteyi GitHub Pages üzerinden veya yonetim.bat içindeki 'Siteyi Önizle' bağlantısından açın.";
      } else {
        box.textContent = "Uygulama listesi yüklenemedi. Lütfen sayfayı yenileyin.";
      }
      appListEl.appendChild(box);
    }
  }

  loadApps();
})();
