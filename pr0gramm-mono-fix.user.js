// ==UserScript==
// @name         pr0gramm – Danke Ohr Mono Audio
// @namespace    https://pr0gramm.com/
// @version      1.2.0
// @description  Detects "Danke linkes/rechtes Ohr" tags and converts video audio to mono (L+R mixed to both channels). Works on the classic site (pr0gramm.com) and the new web app (pr0.app).
// @author       scolastico
// @match        https://pr0gramm.com/*
// @match        https://pr0.app/*
// @grant        none
// @run-at       document-start
// @updateURL    https://raw.githubusercontent.com/scolastico/tampermonkey/master/pr0gramm-mono-fix.user.js
// @downloadURL  https://raw.githubusercontent.com/scolastico/tampermonkey/master/pr0gramm-mono-fix.user.js
// ==/UserScript==

(function () {
    'use strict';

    // Audio Graph State
    let audioCtx = null;
    let sourceNode = null;
    let splitter = null;
    let merger = null;
    let gainL = null;
    let gainR = null;
    let passthroughNode = null;
    let graphVideo = null;
    let monoActive = false;
    let graphBuilt = false;
    let userForced = false;

    // React app multi-navigation cache
    let sourceNodeCache = new WeakMap();

    // Platform State
    let currentItemId = null;
    let knownTags = new Set();
    let domObserver = null;

    // Video Event Listeners
    let boundOnPlaying = null;
    let boundOnTimeupdate = null;
    let boundOnVolumechange = null;

    const OHR_RE = /danke\s+(linkes|rechtes)\s+ohr/i;
    const TOGGLE_ID = 'p0-mono-toggle';
    const TOGGLE_WRAP_ID = 'p0-mono-toggle-wrap';

    function getCtx() {
        if (!audioCtx || audioCtx.state === 'closed') {
            audioCtx = new (window.AudioContext || window.webkitAudioContext)();
            sourceNodeCache = new WeakMap();
            graphBuilt = false;
            sourceNode = null;
        }
        return audioCtx;
    }

    function getSourceNode(ctx, video) {
        let node = sourceNodeCache.get(video);
        if (!node) {
            node = ctx.createMediaElementSource(video);
            sourceNodeCache.set(video, node);
        }
        return node;
    }

    function buildGraph(video) {
        const ctx = getCtx();

        if (video !== graphVideo) {
            if (sourceNode) {
                try { sourceNode.disconnect(); } catch (_) {}
                sourceNode = null;
            }
            graphBuilt = false;
        }

        if (graphBuilt) return;

        sourceNode = getSourceNode(ctx, video);
        graphVideo = video;

        splitter = ctx.createChannelSplitter(2);
        merger = ctx.createChannelMerger(2);

        gainL = ctx.createGain();
        gainR = ctx.createGain();
        gainL.gain.value = 0.5;
        gainR.gain.value = 0.5;

        sourceNode.connect(splitter);
        splitter.connect(gainL, 0);
        splitter.connect(gainR, 1);

        gainL.connect(merger, 0, 0);
        gainR.connect(merger, 0, 0);
        gainL.connect(merger, 0, 1);
        gainR.connect(merger, 0, 1);

        passthroughNode = ctx.createGain();
        passthroughNode.gain.value = 1;
        sourceNode.connect(passthroughNode);

        graphBuilt = true;
    }

    function connectMono() {
        if (!graphBuilt) return;
        const dest = getCtx().destination;
        try { merger.connect(dest); } catch (_) {}
        try { passthroughNode.disconnect(dest); } catch (_) {}
        monoActive = true;
    }

    function connectStereo() {
        if (!graphBuilt) return;
        const dest = getCtx().destination;
        try { passthroughNode.connect(dest); } catch (_) {}
        try { merger.disconnect(dest); } catch (_) {}
        monoActive = false;
    }

    function teardownGraph() {
        detachVideoListeners(graphVideo);
        if (sourceNode) {
            try { sourceNode.disconnect(); } catch (_) {}
            sourceNode = null;
        }
        splitter = merger = gainL = gainR = passthroughNode = null;
        graphVideo = null;
        graphBuilt = false;
        monoActive = false;
    }

    function doApplyMono(video) {
        if (!hasOhrTag() && !userForced) return;
        if (graphBuilt && graphVideo === video && monoActive) return;

        const ctx = getCtx();
        if (ctx.state === 'suspended') {
            console.log('[pr0gramm-mono] Context suspended, waiting...');
            return;
        }

        detachVideoListeners(video);

        try {
            buildGraph(video);
            connectMono();
            insertToggle();
            updateToggleLabel();
            console.log('[pr0gramm-mono] Mono applied, currentSrc:', video.currentSrc);
        } catch (e) {
            console.warn('[pr0gramm-mono] buildGraph failed:', e);
        }
    }

    function scheduleApply(video) {
        if (graphBuilt && graphVideo === video && monoActive) return;

        getCtx().resume().catch(() => {});
        doApplyMono(video);
        if (monoActive) return;

        detachVideoListeners(video);

        boundOnPlaying = () => {
            getCtx().resume().catch(() => {});
            doApplyMono(video);
        };

        boundOnVolumechange = () => {
            getCtx().resume().catch(() => {});
            doApplyMono(video);
        };

        boundOnTimeupdate = () => {
            if (monoActive) {
                detachVideoListeners(video);
                return;
            }
            getCtx().resume().catch(() => {});
            doApplyMono(video);
        };

        video.addEventListener('playing', boundOnPlaying);
        video.addEventListener('volumechange', boundOnVolumechange);
        video.addEventListener('timeupdate', boundOnTimeupdate);
    }

    function detachVideoListeners(video) {
        if (!video) return;
        if (boundOnPlaying) { video.removeEventListener('playing', boundOnPlaying); boundOnPlaying = null; }
        if (boundOnVolumechange) { video.removeEventListener('volumechange', boundOnVolumechange); boundOnVolumechange = null; }
        if (boundOnTimeupdate) { video.removeEventListener('timeupdate', boundOnTimeupdate); boundOnTimeupdate = null; }
    }

    function onToggleClick() {
        if (!graphBuilt) {
            const video = findActiveVideo();
            if (video) {
                userForced = true;
                scheduleApply(video);
            }
            return;
        }
        if (monoActive) {
            connectStereo();
            userForced = false;
        } else {
            connectMono();
            userForced = true;
        }
        updateToggleLabel();
    }

    function buildToggleWrap() {
        const wrap = document.createElement('span');
        wrap.id = TOGGLE_WRAP_ID;
        wrap.style.display = 'inline-flex';
        wrap.style.alignItems = 'center';
        wrap.style.marginLeft = '8px';
        wrap.style.whiteSpace = 'nowrap';

        const toggle = document.createElement('span');
        toggle.id = TOGGLE_ID;
        toggle.className = 'action';
        toggle.style.cursor = 'pointer';
        toggle.style.userSelect = 'none';
        toggle.style.opacity = '0.85';
        toggle.textContent = 'mono: an';
        toggle.addEventListener('click', onToggleClick);

        wrap.appendChild(document.createTextNode('['));
        wrap.appendChild(toggle);
        wrap.appendChild(document.createTextNode(']'));
        return wrap;
    }

    function insertToggle() {
        if (document.getElementById(TOGGLE_WRAP_ID)) return true;

        // pr0.app DOM Insertion
        const meta = document.querySelector('[data-item-section="meta"]');
        if (meta) {
            const userLink = meta.querySelector('a[href^="/user/"]');
            if (userLink) {
                const usernameWrap = userLink.parentElement;
                const row = usernameWrap && usernameWrap.parentElement;
                if (row) {
                    row.appendChild(buildToggleWrap());
                    return true;
                }
            }
        }

        // pr0gramm.com DOM Insertion
        const details = document.querySelector('.item-details');
        if (details) {
            const blockSpan = details.querySelector('.item-block-user');
            if (blockSpan) {
                const wrap = buildToggleWrap();
                let insertAfter = blockSpan;
                const next = blockSpan.nextSibling;
                if (next && next.nodeType === 3 && next.textContent.includes(']')) {
                    insertAfter = next;
                }
                if (insertAfter.nextSibling) {
                    details.insertBefore(wrap, insertAfter.nextSibling);
                } else {
                    details.appendChild(wrap);
                }
                return true;
            }
        }
        return false;
    }

    function removeToggle() {
        const old = document.getElementById(TOGGLE_WRAP_ID);
        if (old) old.remove();
    }

    function updateToggleLabel() {
        const t = document.getElementById(TOGGLE_ID);
        if (t) t.textContent = monoActive ? 'mono: an' : 'mono: aus';
    }

    function ensureToggle() {
        insertToggle();
        updateToggleLabel();
    }

    function scanTagsFromDOM() {
        const groups = document.querySelectorAll('[role="radiogroup"]');
        for (const g of groups) {
            const wrap = g.parentElement;
            if (!wrap) continue;
            const a = wrap.querySelector(':scope > a[href]');
            if (a && OHR_RE.test(a.textContent.trim())) return true;
        }

        const anchors = document.querySelectorAll('.item-tags .tag-link, .tags .tag-link');
        for (const a of anchors) {
            if (OHR_RE.test(a.textContent.trim())) return true;
        }
        return false;
    }

    function hasOhrTag() {
        for (const tag of knownTags) {
            if (OHR_RE.test(tag)) return true;
        }
        return scanTagsFromDOM();
    }

    function interceptXHR() {
        const OrigXHR = window.XMLHttpRequest;
        function PatchedXHR() {
            const xhr = new OrigXHR(...arguments);
            let url = '';
            const origOpen = xhr.open.bind(xhr);

            xhr.open = function (method, targetUrl, ...rest) {
                url = targetUrl;
                return origOpen(method, targetUrl, ...rest);
            };

            xhr.addEventListener('load', () => {
                try {
                    if (url && url.includes('/api/items/info')) {
                        handleApiData(JSON.parse(xhr.responseText));
                    }
                } catch (_) {}
            });
            return xhr;
        }
        PatchedXHR.prototype = OrigXHR.prototype;
        window.XMLHttpRequest = PatchedXHR;
    }

    function interceptFetch() {
        const origFetch = window.fetch.bind(window);
        window.fetch = async function (input, init) {
            const url = typeof input === 'string' ? input : (input.url || '');
            const response = await origFetch(input, init);

            if (url.includes('/api/items/info')) {
                try {
                    response.clone().json().then(handleApiData).catch(() => {});
                } catch (_) {}
            }
            return response;
        };
    }

    function handleApiData(data) {
        if (!data || !Array.isArray(data.tags)) return;
        knownTags = new Set(data.tags.map(t => t.tag));
        evaluateAndApply();
    }

    function itemIdFromUrl() {
        const m = window.location.href.match(/\/(\d{6,})/);
        if (m) return m[1];
        const el = document.querySelector('[data-item-display]');
        return el ? el.getAttribute('data-item-display') : null;
    }

    function onItemChange() {
        const newId = itemIdFromUrl();
        if (newId === currentItemId) return;

        currentItemId = newId;
        knownTags = new Set();
        userForced = false;
        teardownGraph();
        removeToggle();

        if (!currentItemId) return;
        setTimeout(() => evaluateAndApply(), 200);
        setTimeout(() => evaluateAndApply(), 800);
    }

    function evaluateAndApply() {
        ensureToggle();
        if (!hasOhrTag()) return;
        if (graphBuilt && monoActive) return;

        const video = findActiveVideo();
        if (!video) {
            waitForVideo();
            return;
        }
        scheduleApply(video);
    }

    function findActiveVideo() {
        return (
            document.querySelector('[data-item-section="media"] video[src]') ||
            document.querySelector('video[autoplay][src]') ||
            document.querySelector('.item-image-actual') ||
            document.querySelector('.item-image video') ||
            document.querySelector('video[src]') ||
            document.querySelector('video')
        );
    }

    function waitForVideo(attempts = 0) {
        if (attempts > 20) return;
        setTimeout(() => {
            const video = findActiveVideo();
            if (video) evaluateAndApply();
            else waitForVideo(attempts + 1);
        }, 250);
    }

    function nodeIsRelevant(node) {
        if (node.nodeType !== 1) return false;
        if (node.matches && node.matches('[data-item-display], [data-item-section], video')) return true;
        if (node.querySelector && node.querySelector('[data-item-display], [data-item-section="media"], video')) return true;
        if (node.classList && (node.classList.contains('item-container') || node.classList.contains('tag'))) return true;
        if (node.querySelector && node.querySelector('.item-container, .item-image-actual, video')) return true;
        return false;
    }

    function startDomObserver() {
        if (domObserver) return;
        domObserver = new MutationObserver((mutations) => {
            for (const m of mutations) {
                if (m.type !== 'childList' || !m.addedNodes.length) continue;
                for (const node of m.addedNodes) {
                    if (nodeIsRelevant(node)) {
                        onItemChange();
                        setTimeout(() => evaluateAndApply(), 100);
                        break;
                    }
                }
            }
        });
        domObserver.observe(document.body || document.documentElement, {
            childList: true,
            subtree: true
        });
    }

    function patchHistory() {
        const orig = {
            pushState: history.pushState.bind(history),
            replaceState: history.replaceState.bind(history)
        };
        history.pushState = function (...a) { orig.pushState(...a); setTimeout(onItemChange, 50); };
        history.replaceState = function (...a) { orig.replaceState(...a); setTimeout(onItemChange, 50); };
        window.addEventListener('popstate', () => setTimeout(onItemChange, 50));
    }

    function init() {
        interceptXHR();
        interceptFetch();
        patchHistory();
        if (document.body) {
            startDomObserver();
            onItemChange();
        } else {
            document.addEventListener('DOMContentLoaded', () => {
                startDomObserver();
                onItemChange();
            });
        }
    }

    init();
})();
