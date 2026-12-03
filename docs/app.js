(function () {
  "use strict";

  const appListEl = document.getElementById("appList");
  const lastUpdatedEl = document.getElementById("lastUpdated");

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

  function renderAppCard(app) {
    const card = document.createElement("article");
    card.className = "app-card";

    const header = document.createElement("div");
    header.className = "app-header";

    const title = document.createElement("h2");
    title.className = "app-title";
    title.textContent = app.name || "İsimsiz Uygulama";
    header.appendChild(title);

    const releases = Array.isArray(app.releases) ? app.releases : [];
    if (releases.length > 0) {
      header.appendChild(createReleaseBadges(releases[0]));
    }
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

        item.appendChild(info);
        item.appendChild(link);
        list.appendChild(item);
      });

      details.appendChild(list);
      card.appendChild(details);
    }

    return card;
  }

  async function loadApps() {
    try {
      const res = await fetch("./data/apps.json?t=" + Date.now(), {
        cache: "no-store"
      });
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
