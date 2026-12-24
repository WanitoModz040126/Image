const gallery    = document.getElementById('gallery');
const count      = document.getElementById('count');
const fileInput  = document.getElementById('fileInput');

function escapeHtml(s) {
  return String(s).replace(/[&<>"']/g, c => ({
    '&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'
  }[c]));
}

function formatSize(b) {
  if (b < 1024) return b + ' B';
  if (b < 1024 * 1024) return (b / 1024).toFixed(1) + ' KB';
  return (b / 1024 / 1024).toFixed(1) + ' MB';
}

async function load() {
  let files = [];
  try {
    const res = await fetch('/api/files', { cache: 'no-store' });
    files = await res.json();
  } catch (e) {
    gallery.innerHTML = '<p class="empty">⚠️ Error loading files: ' + escapeHtml(e.message) + '</p>';
    return;
  }

  count.textContent = `${files.length} file${files.length !== 1 ? 's' : ''}`;

  if (!files.length) {
    gallery.innerHTML = '<p class="empty">Walang laman ang <code>media/</code> folder. Mag-upload o maglagay ng file.</p>';
    return;
  }

  const bust = Date.now();

  gallery.innerHTML = files.map(f => {
    const name       = escapeHtml(f.name);
    const viewUrl    = `${location.origin}/view/${encodeURIComponent(f.name)}`;
    const directUrl  = `${location.origin}${f.url}?v=${bust}`;
    const mediaSrc   = `${f.url}?v=${bust}`;

    const mediaTag = f.type === 'video'
      ? `<video src="${mediaSrc}#t=0.1" muted preload="metadata" playsinline></video>`
      : `<img src="${mediaSrc}" loading="lazy" alt="${name}" />`;

    return `
      <div class="card">
        <a class="thumb" href="${viewUrl}" target="_blank" rel="noopener">
          ${mediaTag}
          <span class="badge">${f.type}${f.isGif ? ' · gif' : ''}</span>
        </a>
        <div class="info">
          <div class="name" title="${name}">${name}</div>
          <div class="size">${formatSize(f.size)}</div>
          <div class="links">
            <button data-link="${viewUrl}">🔗 Preview Link</button>
            <button data-link="${directUrl}">📥 Direct Link</button>
          </div>
        </div>
      </div>
    `;
  }).join('');

  gallery.querySelectorAll('button[data-link]').forEach(btn => {
    btn.onclick = async () => {
      try {
        await navigator.clipboard.writeText(btn.dataset.link);
        const orig = btn.textContent;
        btn.textContent = '✓ Copied!';
        setTimeout(() => btn.textContent = orig, 1500);
      } catch (e) {
        prompt('Copy this link:', btn.dataset.link);
      }
    };
  });
}

// Upload
fileInput.onchange = async (e) => {
  const file = e.target.files[0];
  if (!file) return;

  const fd = new FormData();
  fd.append('file', file);
  count.textContent = 'Uploading...';

  try {
    const r = await fetch('/upload', { method: 'POST', body: fd });
    const j = await r.json();
    if (!r.ok) throw new Error(j.error || 'Upload failed');
    await load();
  } catch (err) {
    alert('Upload error: ' + err.message);
    await load();
  }
  fileInput.value = '';
};

load();