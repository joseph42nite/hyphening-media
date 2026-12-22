(function () {
  // Portfolio & Case Studies cards (chapter 02) — fills the 6 hand-built
  // card slots with real published case studies from /api/case-studies, in
  // place, so the three.js cloth-fabric effect (which reads each card's
  // background-image once, early in the page's staged scene boot) still
  // picks up real cover photos instead of the shipped demo stills. A slot
  // with no matching case study is hidden. If the fetch fails or nothing is
  // published yet, every slot is left pointing to /case-studies so clicking
  // any card or case study flag takes the visitor to the case studies view.
  function esc(s) { return String(s == null ? '' : s); }

  function toEmbedUrl(url) {
    if (!url) return null;
    var str = String(url).trim();
    if (!str) return null;
    var iframeMatch = str.match(/src=["']([^"']+)["']/i);
    if (iframeMatch) str = iframeMatch[1].trim();
    if (!/^https?:\/\//i.test(str)) str = 'https://' + str;
    try {
      var u = new URL(str);
      var host = u.hostname.toLowerCase();
      if (host.indexOf('youtube.com') !== -1 || host.indexOf('youtu.be') !== -1) {
        var videoId = null;
        if (host.indexOf('youtu.be') !== -1) {
          videoId = u.pathname.replace(/^\/+/, '').split('/')[0];
        } else if (u.pathname.indexOf('/shorts/') !== -1) {
          var m = u.pathname.match(/\/shorts\/([a-zA-Z0-9_-]+)/);
          if (m) videoId = m[1];
        } else if (u.pathname.indexOf('/live/') !== -1) {
          var m = u.pathname.match(/\/live\/([a-zA-Z0-9_-]+)/);
          if (m) videoId = m[1];
        } else if (u.pathname.indexOf('/embed/') !== -1) {
          var m = u.pathname.match(/\/embed\/([a-zA-Z0-9_-]+)/);
          if (m) videoId = m[1];
        } else {
          videoId = u.searchParams.get('v');
        }
        if (videoId) {
          videoId = videoId.replace(/[^a-zA-Z0-9_-]/g, '');
          return 'https://www.youtube-nocookie.com/embed/' + videoId;
        }
      }
      if (host.indexOf('vimeo.com') !== -1) {
        var vm = u.pathname.match(/\/(\d+)/);
        if (vm) return 'https://player.vimeo.com/video/' + vm[1];
      }
      return str;
    } catch (e) {
      return str;
    }
  }

  function wireCardClicks() {
    var cards = document.querySelectorAll('#cards > .card, #cur > .card, .cur-cards > .card');
    cards.forEach(function (card) {
      if (card.__wiredClick) return;
      card.__wiredClick = true;
      card.addEventListener('click', function (e) {
        var href = this.getAttribute('href');
        if (href && href !== '#' && !href.startsWith('#')) {
          if (window.parent && window.parent !== window) {
            window.parent.postMessage({ type: 'NAVIGATE_ROUTE', url: href }, '*');
          }
        }
      });
    });
  }

  // Every video from every published case study, side by side under the
  // cards. Each shows a poster first and loads its player only when tapped,
  // so a row of videos costs the page no more than a row of images.
  function renderVideoRow(studies) {
    var box = document.querySelector('.port-video');
    var row = box && box.querySelector('.port-reel');
    if (!row) return;
    var items = [];
    studies.forEach(function (cs) {
      var list = [];
      try { list = JSON.parse(cs.video_embed_urls || '[]') || []; } catch (e) {}
      list.forEach(function (url) {
        var embed = url && toEmbedUrl(url);
        if (embed) items.push({ url: String(url), embed: embed, client: cs.client_name || cs.title });
      });
    });
    if (!items.length) return;

    items.forEach(function (v) {
      var yt = v.embed.match(/youtube-nocookie\.com\/embed\/([a-zA-Z0-9_-]+)/);
      var fig = document.createElement('figure');
      fig.className = 'port-reel-item' + (/\/shorts\//.test(v.url) ? ' is-short' : '');
      fig.setAttribute('role', 'listitem');
      var fr = document.createElement('div');
      fr.className = 'port-video-fr';
      var btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'port-poster';
      btn.setAttribute('aria-label', 'Play the ' + esc(v.client) + ' video');
      if (yt) {
        var img = document.createElement('img');
        img.src = 'https://i.ytimg.com/vi/' + yt[1] + '/hqdefault.jpg';
        img.alt = '';
        img.loading = 'lazy';
        btn.appendChild(img);
      }
      var play = document.createElement('span');
      play.className = 'port-play';
      btn.appendChild(play);
      btn.addEventListener('click', function () {
        var f = document.createElement('iframe');
        f.src = v.embed + (v.embed.indexOf('?') === -1 ? '?' : '&') + 'autoplay=1&playsinline=1';
        f.title = esc(v.client) + ' video, from the case study';
        f.allow = 'accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture; web-share';
        f.referrerPolicy = 'strict-origin-when-cross-origin';
        f.allowFullscreen = true;
        fr.replaceChild(f, btn);
      });
      fr.appendChild(btn);
      var cap = document.createElement('figcaption');
      cap.className = 'port-video-cap';
      cap.textContent = 'From our ' + esc(v.client) + ' case study';
      fig.appendChild(fr);
      fig.appendChild(cap);
      row.appendChild(fig);
    });
    box.style.display = 'block';

    // Arrow buttons for mouse users, shown only while the row overflows.
    var nav = box.querySelector('.port-reel-nav');
    if (!nav) return;
    var btns = nav.querySelectorAll('.port-reel-btn');
    var sync = function () {
      var max = row.scrollWidth - row.clientWidth;
      nav.hidden = max < 4;
      btns[0].disabled = row.scrollLeft < 4;
      btns[1].disabled = row.scrollLeft > max - 4;
    };
    btns.forEach(function (b) {
      b.addEventListener('click', function () {
        var step = row.firstElementChild ? row.firstElementChild.getBoundingClientRect().width : 300;
        row.scrollBy({ left: Number(b.getAttribute('data-dir')) * (step + 20), behavior: 'smooth' });
      });
    });
    row.addEventListener('scroll', sync, { passive: true });
    addEventListener('resize', sync, { passive: true });
    sync();
  }

  // Wire click navigation on static cards immediately
  wireCardClicks();

  fetch('/api/case-studies')
    .then(function (r) { return r.json(); })
    .then(function (data) {
      var studies = (data && data.case_studies) || [];
      var slots = document.querySelectorAll('#cards > .card');

      if (studies.length) {
        studies.slice(0, slots.length).forEach(function (cs, i) {
          var slot = slots[i];
          var fr = slot.querySelector('.card-fr');
          var glow = slot.querySelector('.glow');
          var lab = slot.querySelector('.card-lab');
          var labTag = lab && lab.querySelector('.card-tag');
          var labB = lab && lab.querySelector('b');
          var labClient = lab && lab.querySelector('.card-client');
          var labJp = lab && lab.querySelector('.jp');
          var meta = slot.querySelector('.card-meta');
          var metaLeft = meta && meta.children[0];
          var metaRight = meta && meta.children[1];

          slot.href = '/case-studies/' + cs.slug;
          slot.target = '_top';
          fr.style.background = cs.cover_image_url
            ? ('linear-gradient(180deg,rgba(3,6,9,.05) 36%,rgba(3,6,9,.74) 100%), url(\'' + cs.cover_image_url + '\') center / cover no-repeat')
            : 'linear-gradient(150deg,#101a1d,#0a0d10 62%,#1a0c0b)';
          if (glow) glow.remove();
          if (labTag) labTag.textContent = 'Case Study ' + String(i + 1).padStart(2, '0');
          if (labB) labB.textContent = esc(cs.title);
          var clientText = cs.client_name || (cs.written_by ? ('By ' + esc(cs.written_by)) : '');
          if (labClient) labClient.textContent = clientText;
          if (labJp) labJp.remove();
          if (metaLeft) metaLeft.textContent = '';
          if (metaRight) metaRight.textContent = String(i + 1).padStart(2, '0') + ' / ' + String(studies.length).padStart(2, '0');
        });

        for (var j = studies.length; j < slots.length; j++) {
          slots[j].style.display = 'none';
        }

        renderVideoRow(studies);
      } else {
        // Fallback: ensure all default demo cards link to /case-studies
        slots.forEach(function (slot) {
          slot.href = '/case-studies';
          slot.target = '_top';
        });
      }

      wireCardClicks();

      // The three.js boot sequence builds the cloth-fabric effect on each
      // card early (reading its background-image once); this fetch usually
      // loses that race, so re-run it now that real images are in place.
      // buildCardCloth is re-entrant-safe — it skips frames already wrapped.
      if (window.__rebuildCardCloth) window.__rebuildCardCloth();
    })
    .catch(function (err) {
      console.warn('[case-study-cards] skipped:', err);
      wireCardClicks();
    });
})();
(function () {
  // Blog preview section — hidden unless Hyphening Media's own blog_enabled
  // flag (crm_clients row, same on/off switch used for client blogs) is on.
  function esc(s) { return String(s == null ? '' : s); }

  function renderCards(posts) {
    var wrap = document.getElementById('blogCards');
    posts.forEach(function (p) {
      var a = document.createElement('a');
      a.className = 'blog-card';
      a.href = '/blog/' + p.slug;
      a.target = '_top';

      var fr = document.createElement('div');
      fr.className = 'blog-card-fr';
      if (p.cover_image_url) {
        var img = document.createElement('img');
        img.src = p.cover_image_url;
        img.alt = '';
        img.loading = 'lazy';
        fr.appendChild(img);
      }
      var lab = document.createElement('div');
      lab.className = 'blog-card-lab';
      lab.textContent = esc(p.title);
      fr.appendChild(lab);

      var meta = document.createElement('div');
      meta.className = 'blog-card-meta';
      var left = document.createElement('span');
      left.textContent = esc(p.category || 'Blog');
      var right = document.createElement('span');
      right.textContent = p.read_time ? (p.read_time + ' min read') : '';
      meta.appendChild(left);
      meta.appendChild(right);

      a.appendChild(fr);
      a.appendChild(meta);
      wrap.appendChild(a);
    });
  }

  fetch('/api/blog/landing-flag')
    .then(function (r) { return r.json(); })
    .then(function (flag) {
      if (!flag || !flag.blog_enabled) return;
      return fetch('/api/blog?limit=3')
        .then(function (r) { return r.json(); })
        .then(function (data) {
          var posts = (data && data.posts) || [];
          if (!posts.length) return;
          renderCards(posts);
          document.getElementById('blogPreview').style.display = '';
        });
    })
    .catch(function (err) { console.warn('[blog-preview] skipped:', err); });
})();
