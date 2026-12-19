/**
 * Add to Watch Later Button on Thumbnails
 * Adds a button on video thumbnails (both regular and Shorts) to quickly add to Watch Later playlist
 * Uses the playlist API bridge (main world) to call YouTube's playlist/edit_playlist endpoint
 */

import { createLogger } from './utils/logger.js';
import { extractVideoId, isValidVideoId } from './watched-history/videoId.js';
import {
    FEED_RENDERER_SELECTOR,
    VIDEO_LINK_SELECTOR,
    VIDEO_ID_PATTERN
} from './playlist-multi-select/constants.js';

const logger = createLogger('AddToWatchLater');

let isInitialized = false;
let isEnabled = true;
let mutationObserver = null;
let renderTimer = null;
let lastUrl = location.href;

const pendingContainers = new Set();
const MAX_PENDING_NODES = 2000;
const RENDER_DEBOUNCE_MS = 120;

const WATCH_LATER_PLAYLIST_ID = 'WL';
const WATCH_LATER_BUTTON_CLASS = 'yt-commander-watch-later-button';
const WATCH_LATER_BUTTON_HIDDEN_CLASS = 'yt-commander-watch-later-button-hidden';
const WATCH_LATER_THUMB_ATTR = 'data-yt-commander-watch-later';

const BRIDGE_SOURCE = 'yt-commander';
const REQUEST_TYPE = 'YT_COMMANDER_PLAYLIST_BRIDGE_REQUEST';
const RESPONSE_TYPE = 'YT_COMMANDER_PLAYLIST_BRIDGE_RESPONSE';
const ACTION_ADD_TO_PLAYLISTS = 'ADD_TO_PLAYLISTS';

/**
 * Wait helper
 * @param {number} ms
 * @returns {Promise<void>}
 */
function sleep(ms) {
    return new Promise(resolve => setTimeout(resolve, ms));
}

/**
 * Send request to main world playlist API bridge
 * @param {string} action
 * @param {object} payload
 * @returns {Promise<any>}
 */
function sendBridgeRequest(action, payload) {
    return new Promise((resolve, reject) => {
        const requestId = `watch-later-${Date.now()}-${Math.random().toString(36).substr(2, 9)}`;
        const timeoutId = setTimeout(() => {
            pendingRequests.delete(requestId);
            reject(new Error('Bridge request timeout'));
        }, 15000);

        const pendingRequests = window.__ytCommanderWatchLaterPending || new Map();
        pendingRequests.set(requestId, { resolve, reject, timeoutId });
        window.__ytCommanderWatchLaterPending = pendingRequests;

        window.postMessage({
            source: BRIDGE_SOURCE,
            type: REQUEST_TYPE,
            action,
            payload,
            requestId
        }, '*');
    });
}

/**
 * Handle bridge response from main world
 * @param {MessageEvent} event
 */
function handleBridgeResponse(event) {
    if (event.source !== window || !event.data || typeof event.data !== 'object') {
        return;
    }

    const message = event.data;
    if (message.source !== BRIDGE_SOURCE || message.type !== RESPONSE_TYPE) {
        return;
    }

    const requestId = message.requestId;
    const pendingRequests = window.__ytCommanderWatchLaterPending || new Map();
    const pending = pendingRequests.get(requestId);

    if (!pending) {
        return;
    }

    pendingRequests.delete(requestId);
    clearTimeout(pending.timeoutId);

    if (message.success === true) {
        pending.resolve(message.data);
    } else {
        pending.reject(new Error(message.error || 'Bridge request failed'));
    }
}

/**
 * Add video to Watch Later via bridge (calls main world playlist/edit_playlist)
 * @param {string} videoId
 * @returns {Promise<boolean>}
 */
async function addToWatchLater(videoId) {
    if (!isValidVideoId(videoId)) return false;

    try {
        const response = await sendBridgeRequest(ACTION_ADD_TO_PLAYLISTS, {
            videoIds: [videoId],
            playlistIds: [WATCH_LATER_PLAYLIST_ID],
            playlistTitles: ['Watch later']
        });

        return response?.successCount > 0;
    } catch (error) {
        logger.error('Failed to add to Watch Later', { videoId, error });
        return false;
    }
}

/**
 * Show a toast notification via the bridge
 * @param {string} message
 * @param {'info'|'success'|'error'} [type='info']
 */
function showToast(message, type = 'info') {
    window.postMessage({
        source: BRIDGE_SOURCE,
        type: REQUEST_TYPE,
        action: 'SHOW_NATIVE_TOAST',
        payload: { message, type }
    }, '*');
}

/**
 * Inject styles for the Watch Later button
 */
function injectStyles() {
    if (document.getElementById('yt-commander-watch-later-styles')) return;

    const style = document.createElement('style');
    style.id = 'yt-commander-watch-later-styles';
    style.textContent = `
        .${WATCH_LATER_BUTTON_CLASS} {
            position: absolute !important;
            bottom: 8px !important;
            left: 50% !important;
            transform: translateX(-50%) !important;
            z-index: 15 !important;
            width: 36px !important;
            height: 36px !important;
            border-radius: 50% !important;
            background: rgba(0, 0, 0, 0.75) !important;
            border: 1px solid rgba(255, 255, 255, 0.15) !important;
            color: #fff !important;
            display: flex !important;
            align-items: center !important;
            justify-content: center !important;
            cursor: pointer !important;
            opacity: 1 !important;
            pointer-events: auto !important;
            transition: background-color 0.18s ease, transform 0.18s ease !important;
            box-shadow: 0 2px 8px rgba(0, 0, 0, 0.35) !important;
            backdrop-filter: blur(4px) !important;
            -webkit-backdrop-filter: blur(4px) !important;
        }

        .${WATCH_LATER_BUTTON_CLASS}:hover {
            background: rgba(0, 0, 0, 0.9) !important;
            border-color: rgba(255, 255, 255, 0.3) !important;
            transform: translateX(-50%) scale(1.05) !important;
        }

        .${WATCH_LATER_BUTTON_CLASS}:active {
            transform: translateX(-50%) scale(0.95) !important;
        }

        .${WATCH_LATER_BUTTON_CLASS}.is-in-watch-later {
            background: #1f5f3d !important;
            border-color: rgba(62, 166, 255, 0.5) !important;
        }

        .${WATCH_LATER_BUTTON_CLASS}.is-in-watch-later:hover {
            background: #247a4a !important;
        }

        .${WATCH_LATER_BUTTON_CLASS}.is-in-watch-later svg {
            fill: #8dffb6 !important;
        }

        .${WATCH_LATER_BUTTON_CLASS}.is-saving {
            opacity: 0.7 !important;
            pointer-events: none !important;
        }

        .${WATCH_LATER_BUTTON_CLASS} svg {
            width: 20px !important;
            height: 20px !important;
            fill: #fff !important;
            opacity: 0.95 !important;
            pointer-events: none !important;
            transition: fill 0.18s ease !important;
        }

        .${WATCH_LATER_BUTTON_CLASS}:hover svg {
            opacity: 1 !important;
        }

        /* Ensure thumbnail containers have relative positioning */
        [${WATCH_LATER_THUMB_ATTR}="true"] {
            position: relative !important;
        }

        /* Shorts specific adjustments */
        ytd-reel-item-renderer [${WATCH_LATER_THUMB_ATTR}="true"] .${WATCH_LATER_BUTTON_CLASS},
        ytd-shorts-lockup-view-model [${WATCH_LATER_THUMB_ATTR}="true"] .${WATCH_LATER_BUTTON_CLASS},
        ytm-shorts-lockup-view-model [${WATCH_LATER_THUMB_ATTR}="true"] .${WATCH_LATER_BUTTON_CLASS},
        ytm-shorts-lockup-view-model-v2 [${WATCH_LATER_THUMB_ATTR}="true"] .${WATCH_LATER_BUTTON_CLASS} {
            bottom: 12px !important;
            width: 32px !important;
            height: 32px !important;
        }

        ytd-reel-item-renderer [${WATCH_LATER_THUMB_ATTR}="true"] .${WATCH_LATER_BUTTON_CLASS} svg,
        ytd-shorts-lockup-view-model [${WATCH_LATER_THUMB_ATTR}="true"] .${WATCH_LATER_BUTTON_CLASS} svg,
        ytm-shorts-lockup-view-model [${WATCH_LATER_THUMB_ATTR}="true"] .${WATCH_LATER_BUTTON_CLASS} svg,
        ytm-shorts-lockup-view-model-v2 [${WATCH_LATER_THUMB_ATTR}="true"] .${WATCH_LATER_BUTTON_CLASS} svg {
            width: 18px !important;
            height: 18px !important;
        }

        /* Grid/compact video renderers */
        ytd-grid-video-renderer [${WATCH_LATER_THUMB_ATTR}="true"] .${WATCH_LATER_BUTTON_CLASS},
        ytd-compact-video-renderer [${WATCH_LATER_THUMB_ATTR}="true"] .${WATCH_LATER_BUTTON_CLASS},
        ytd-rich-grid-slim-media [${WATCH_LATER_THUMB_ATTR}="true"] .${WATCH_LATER_BUTTON_CLASS} {
            width: 30px !important;
            height: 30px !important;
            bottom: 6px !important;
        }

        ytd-grid-video-renderer [${WATCH_LATER_THUMB_ATTR}="true"] .${WATCH_LATER_BUTTON_CLASS} svg,
        ytd-compact-video-renderer [${WATCH_LATER_THUMB_ATTR}="true"] .${WATCH_LATER_BUTTON_CLASS} svg,
        ytd-rich-grid-slim-media [${WATCH_LATER_THUMB_ATTR}="true"] .${WATCH_LATER_BUTTON_CLASS} svg {
            width: 16px !important;
            height: 16px !important;
        }

        /* Playlist video renderer */
        ytd-playlist-video-renderer [${WATCH_LATER_THUMB_ATTR}="true"] .${WATCH_LATER_BUTTON_CLASS},
        ytd-playlist-panel-video-renderer [${WATCH_LATER_THUMB_ATTR}="true"] .${WATCH_LATER_BUTTON_CLASS} {
            width: 28px !important;
            height: 28px !important;
            bottom: 6px !important;
        }

        ytd-playlist-video-renderer [${WATCH_LATER_THUMB_ATTR}="true"] .${WATCH_LATER_BUTTON_CLASS} svg,
        ytd-playlist-panel-video-renderer [${WATCH_LATER_THUMB_ATTR}="true"] .${WATCH_LATER_BUTTON_CLASS} svg {
            width: 16px !important;
            height: 16px !important;
        }

        /* Hide button by default for non-hover */
        .${WATCH_LATER_BUTTON_HIDDEN_CLASS} {
            display: none !important;
        }

        /* Prevent button from triggering mini-player on Shorts - capture phase handlers */
        ytd-reel-item-renderer .${WATCH_LATER_BUTTON_CLASS},
        ytd-shorts-lockup-view-model .${WATCH_LATER_BUTTON_CLASS},
        ytm-shorts-lockup-view-model .${WATCH_LATER_BUTTON_CLASS},
        ytm-shorts-lockup-view-model-v2 .${WATCH_LATER_BUTTON_CLASS} {
            pointer-events: auto !important;
        }

        ytd-reel-item-renderer .${WATCH_LATER_BUTTON_CLASS}:hover,
        ytd-shorts-lockup-view-model .${WATCH_LATER_BUTTON_CLASS}:hover,
        ytm-shorts-lockup-view-model .${WATCH_LATER_BUTTON_CLASS}:hover,
        ytm-shorts-lockup-view-model-v2 .${WATCH_LATER_BUTTON_CLASS}:hover {
            z-index: 100 !important;
        }
    `;

    document.head.appendChild(style);
}

/**
 * Create the Watch Later button element
 * @param {string} videoId
 * @returns {HTMLButtonElement}
 */
function createWatchLaterButton(videoId) {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = WATCH_LATER_BUTTON_CLASS;
    button.setAttribute('aria-label', 'Add to Watch later');
    button.setAttribute('title', 'Add to Watch later');
    button.setAttribute('data-yt-commander-video-id', videoId);

    // Watch Later icon (clock/folder with clock)
    button.innerHTML = `
        <svg viewBox="0 0 24 24" xmlns="http://www.w3.org/2000/svg">
            <path d="M3.5 7h5.7l1.3-1.5h10c.83 0 1.5.67 1.5 1.5v1.5h-18.5V7zm0 2.5h18.5v8.5c0 .83-.67 1.5-1.5 1.5H5c-.83 0-1.5-.67-1.5-1.5v-8.5z" fill="currentColor"/>
            <circle cx="12" cy="15.5" r="3.5" fill="none" stroke="currentColor" stroke-width="2"/>
            <path d="M12 12v2.5l1.5 1.5" stroke="currentColor" stroke-width="2" stroke-linecap="round"/>
        </svg>
    `;

    // Prevent event propagation to avoid triggering mini-player - capture phase
    button.addEventListener('mouseenter', (e) => {
        e.stopPropagation();
    }, true);

    button.addEventListener('mouseover', (e) => {
        e.stopPropagation();
    }, true);

    button.addEventListener('mousemove', (e) => {
        e.stopPropagation();
    }, true);

    button.addEventListener('click', async (event) => {
        event.preventDefault();
        event.stopPropagation();
        event.stopImmediatePropagation();

        const btn = event.currentTarget;
        const vid = btn.getAttribute('data-yt-commander-video-id');

        if (!isValidVideoId(vid)) return;

        // Prevent double-clicks
        if (btn.classList.contains('is-saving')) return;
        btn.classList.add('is-saving');
        btn.disabled = true;

        try {
            const isAlreadyIn = btn.classList.contains('is-in-watch-later');
            const success = await addToWatchLater(vid);

            if (success) {
                if (!isAlreadyIn) {
                    btn.classList.add('is-in-watch-later');
                    btn.setAttribute('aria-label', 'In Watch later');
                    btn.setAttribute('title', 'In Watch later');
                    // Change icon to checkmark
                    btn.innerHTML = `
                        <svg viewBox="0 0 24 24" xmlns="http://www.w3.org/2000/svg">
                            <path d="M9 16.17L4.83 12l-1.42 1.41L9 19 21 7l-1.41-1.41L9 16.17z" fill="currentColor"/>
                        </svg>
                    `;
                }
                showToast('Added to Watch later');
            } else {
                showToast('Failed to add to Watch later', 'error');
            }
        } catch (error) {
            logger.error('Error adding to Watch Later', error);
            showToast('Failed to add to Watch later', 'error');
        } finally {
            btn.classList.remove('is-saving');
            btn.disabled = false;
        }
    }, true); // Use capture phase

    return button;
}

/**
 * Find the thumbnail anchor element in a container
 * @param {Element} container
 * @returns {Element|null}
 */
function findThumbnailAnchor(container) {
    const selectors = [
        'ytd-thumbnail',
        'yt-thumbnail-view-model',
        'ytm-shorts-lockup-view-model',
        'ytm-shorts-lockup-view-model-v2',
        'a#thumbnail',
        '#thumbnail'
    ];

    for (const selector of selectors) {
        const thumb = container.querySelector(selector);
        if (thumb) return thumb;
    }
    return null;
}

/**
 * Extract video ID from a container
 * @param {Element} container
 * @returns {string|null}
 */
function extractVideoIdFromContainer(container) {
    const link = container.querySelector(VIDEO_LINK_SELECTOR);
    if (!link || !link.href) return null;
    return extractVideoId(link.href);
}

/**
 * Decorate a container with the Watch Later button
 * @param {Element} container
 */
async function decorateContainer(container) {
    if (!container || !container.isConnected) return;

    // Skip if already decorated
    const thumbnail = findThumbnailAnchor(container);
    if (!thumbnail) return;

    if (thumbnail.hasAttribute(WATCH_LATER_THUMB_ATTR)) return;

    const videoId = extractVideoIdFromContainer(container);
    if (!isValidVideoId(videoId)) return;

    // Mark thumbnail as having the button
    thumbnail.setAttribute(WATCH_LATER_THUMB_ATTR, 'true');
    thumbnail.style.position = 'relative';

    // Create and append button
    const button = createWatchLaterButton(videoId);
    thumbnail.appendChild(button);
}

/**
 * Collect candidate containers from an added node
 * @param {Node} node
 * @returns {boolean}
 */
function collectCandidateContainers(node) {
    if (!node || node.nodeType !== Node.ELEMENT_NODE) return false;

    const element = /** @type {Element} */ (node);
    let found = false;

    if (element.matches(FEED_RENDERER_SELECTOR)) {
        pendingContainers.add(element);
        found = true;
    }

    if (typeof element.querySelectorAll === 'function') {
        const matches = element.querySelectorAll(FEED_RENDERER_SELECTOR);
        if (matches.length > 0) {
            found = true;
            for (const match of matches) {
                pendingContainers.add(match);
            }
        }
    }

    if (pendingContainers.size > MAX_PENDING_NODES) {
        pendingContainers.clear();
        found = true;
    }

    return found;
}

/**
 * Debounced render scheduler
 * @param {string} reason
 * @param {boolean} [forceFullScan]
 */
function scheduleRender(reason, forceFullScan = false) {
    if (!isEnabled) return;

    if (forceFullScan) fullScanRequested = true;

    if (renderTimer) return;

    renderTimer = setTimeout(() => {
        renderTimer = null;
        flushRenderQueue().catch((error) => {
            logger.error(`Render flush failed (${reason})`, error);
        });
    }, RENDER_DEBOUNCE_MS);
}

let fullScanRequested = false;
let flushing = false;
let flushAgain = false;

/**
 * Flush pending/full render queue in chunks
 * @returns {Promise<void>}
 */
async function flushRenderQueue() {
    if (!isEnabled) return;

    if (flushing) { flushAgain = true; return; }

    flushing = true;

    try {
        const toProcess = new Set();

        if (fullScanRequested) {
            fullScanRequested = false;
            const allContainers = document.querySelectorAll(FEED_RENDERER_SELECTOR);
            for (const container of allContainers) toProcess.add(container);
        }

        if (pendingContainers.size > 0) {
            for (const container of pendingContainers) toProcess.add(container);
            pendingContainers.clear();
        }

        if (toProcess.size === 0) return;

        const batch = Array.from(toProcess);
        const chunkSize = 120;

        for (let i = 0; i < batch.length; i += chunkSize) {
            const slice = batch.slice(i, i + chunkSize);
            for (const container of slice) await decorateContainer(container);
            await nextAnimationFrame();
        }
    } finally {
        flushing = false;
        if (flushAgain) { flushAgain = false; scheduleRender('flush-again'); }
    }
}

/**
 * Yield to the browser between render chunks
 * @returns {Promise<void>}
 */
function nextAnimationFrame() {
    return new Promise(resolve => requestAnimationFrame(() => resolve()));
}

/**
 * Start mutation observer for new feed nodes
 */
function startMutationObserver() {
    if (mutationObserver || !document.body) return;

    mutationObserver = new MutationObserver((mutations) => {
        if (!isEnabled) return;

        if (location.href !== lastUrl) {
            lastUrl = location.href;
            fullScanRequested = true;
        }

        let foundCandidate = false;

        for (const mutation of mutations) {
            if (mutation.type !== 'childList' || mutation.addedNodes.length === 0) continue;
            for (const node of mutation.addedNodes) {
                foundCandidate = collectCandidateContainers(node) || foundCandidate;
            }
        }

        if (foundCandidate || fullScanRequested) scheduleRender('mutation');
    });

    mutationObserver.observe(document.body, { childList: true, subtree: true });
}

/**
 * Handle navigation changes
 */
function onNavigate() {
    if (location.href === lastUrl) return;
    lastUrl = location.href;
    fullScanRequested = true;
    scheduleRender('navigate', true);
}

/**
 * Handle visibility/focus changes
 */
function onVisibilityOrFocus() {
    if (document.hidden) return;
    fullScanRequested = true;
    scheduleRender('foreground-refresh', true);
}

/**
 * Initialize the module
 * @returns {Promise<void>}
 */
async function initAddToWatchLater() {
    if (isInitialized) return;

    logger.info('Initializing Add to Watch Later button on thumbnails');

    injectStyles();

    // Set up bridge response listener
    window.addEventListener('message', handleBridgeResponse);

    // Set up navigation listeners
    document.addEventListener('yt-navigate-finish', onNavigate);
    window.addEventListener('popstate', onNavigate);
    document.addEventListener('visibilitychange', onVisibilityOrFocus);
    window.addEventListener('focus', onVisibilityOrFocus);

    startMutationObserver();
    scheduleRender('init', true);

    isInitialized = true;
    logger.info('Add to Watch Later initialized');
}

/**
 * Enable the feature
 */
function enable() {
    if (isEnabled) return;
    isEnabled = true;
    startMutationObserver();
    scheduleRender('enable', true);
}

/**
 * Disable the feature
 */
function disable() {
    if (!isEnabled) return;

    isEnabled = false;

    if (mutationObserver) {
        mutationObserver.disconnect();
        mutationObserver = null;
    }

    if (renderTimer) {
        clearTimeout(renderTimer);
        renderTimer = null;
    }

    // Remove all buttons
    const buttons = document.querySelectorAll(`.${WATCH_LATER_BUTTON_CLASS}`);
    buttons.forEach(btn => btn.remove());

    const thumbs = document.querySelectorAll(`[${WATCH_LATER_THUMB_ATTR}="true"]`);
    thumbs.forEach(thumb => thumb.removeAttribute(WATCH_LATER_THUMB_ATTR));
}

/**
 * Cleanup
 */
function cleanup() {
    disable();

    if (renderTimer) {
        clearTimeout(renderTimer);
        renderTimer = null;
    }

    document.removeEventListener('yt-navigate-finish', onNavigate);
    window.removeEventListener('popstate', onNavigate);
    document.removeEventListener('visibilitychange', onVisibilityOrFocus);
    window.removeEventListener('focus', onVisibilityOrFocus);

    window.removeEventListener('message', handleBridgeResponse);

    const style = document.getElementById('yt-commander-watch-later-styles');
    if (style) style.remove();

    isInitialized = false;
}

window.ytCommanderAddToWatchLater = {
    init: initAddToWatchLater,
    enable,
    disable,
    cleanup
};

export {
    initAddToWatchLater,
    enable,
    disable,
    cleanup
};