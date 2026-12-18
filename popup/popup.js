(function () {
  'use strict';

  const listEl = document.getElementById('historyList');
  const clearBtn = document.getElementById('clearBtn');

  function renderHistory(items) {
    if (!items || items.length === 0) {
      listEl.innerHTML = '<div class="empty">在视频、GIF 或图片上右键选择「下载媒体」</div>';
      return;
    }
    listEl.innerHTML = '';
    for (const item of items) {
      const row = document.createElement('div');
      row.className = 'history-item';

      const name = document.createElement('div');
      name.className = 'history-name';
      name.textContent = item.filename || item.title || 'media';
      name.title = name.textContent;

      const tag = document.createElement('span');
      tag.className = 'history-tag';
      tag.textContent = item.platform || 'WEB';

      row.appendChild(name);
      row.appendChild(tag);
      listEl.appendChild(row);
    }
  }

  async function load() {
    const { recentDownloads = [] } = await chrome.storage.local.get('recentDownloads');
    renderHistory(recentDownloads);
  }

  clearBtn.addEventListener('click', async () => {
    await chrome.storage.local.set({ recentDownloads: [] });
    renderHistory([]);
  });

  load();
})();
