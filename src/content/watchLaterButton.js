/**
 * Watch Later Button on Thumbnails
 * Adds a "Watch Later" button overlay on video thumbnails (both regular and Shorts)
 */

import { createLogger } from './utils/logger.js';
import { extractVideoId, isValidVideoId } from './watched-history/videoId.js';
import {
    FEED_RENDERER_SELECTOR,
    VIDEO_LINK_SELECTOR,
    VIDEO_ID_PATTERN
} from './playlist-multi-select/constants.js';
import { ACTIONS } from './playlist-multi-select/constants.js';
import { createBridgeClient } from './playlist-multi-select/bridge.js';

const logger = createLogger('WatchLaterButton');

const WATCH_LATER_PLAYLIST_ID = 'WL';
const BUTTON_CLASS = 'yt-commander-watch-later-button';
const BUTTON_ADDED_CLASS = 'yt-commander-watch-later-button-added';
const THUMBNAIL_SELECTOR = 'ytd-thumbnail, ytd-playlist-thumbnail, yt-thumbnail-view-model, a#thumbnail';

const BRIDGE_SOURCE = 'yt-commander';
const REQUEST_TYPE = 'YT_COMMANDER_PLAYLIST_BRIDGE_REQUEST';
const RESPONSE_TYPE = 'YT_COMMANDER_PLAYLIST_BRIDGE_RESPONSE';
const REQUEST_TIMEOUT_MS = 15000;

const bridgeClient = createBridgeClient({
    source: BRIDGE_SOURCE,
    requestType: REQUEST_TYPE,
    responseType: RESPONSE_TYPE,
    timeoutMs: REQUEST_TIMEOUT_MS,
    requestPrefix: 'ytc-watch-later'
});

let isInitialized = false;
let isEnabled = true;
let mutationObserver = null;
let renderTimer = null;
let lastUrl = location.href;
const pendingContainers = new Set();

/**
 * Initialize the watch later button module
 */
export async function initWatchLaterButton() {
    if (isInitialized) {
        return;
    }

    logger.info('Initializing Watch Later button on thumbnails');

    injectStyles();
    attachListeners();
    startMutationObserver();

    isInitialized = true;
    scheduleRender('init', true);

    logger.info('Watch Later button initialized');
}

/**
 * Inject styles for the watch later button
 */
function injectStyles() {
    if (document.getElementById('yt-commander-watch-later-button-styles')) {
        return;
    }

    const style = document.createElement('style');
    style.id = 'yt-commander-watch-later-button-styles';
    style.textContent = `
        .${BUTTON_CLASS} {
            position: absolute !important;
            bottom: 8px !important;
            left: 50% !important;
            transform: translateX(-50%) !important;
            z-index: 1000 !important;
            width: 44px !important;
            height: 44px !important;
            border-radius: 50% !important;
            border: none !important;
            background: rgba(0, 0, 0, 0.7) !important;
            color: #fff !important;
            display: flex !important;
            align-items: center !important;
            justify-content: center !important;
            cursor: pointer !important;
            opacity: 0 !important;
            visibility: hidden !important;
            transition: opacity 0.2s ease, visibility 0.2s ease, background-color 0.2s ease, transform 0.2s ease !important;
            box-shadow: 0 2px 8px rgba(0, 0, 0, 0.4) !important;
            pointer-events: auto !important;
        }

        .${BUTTON_CLASS}:hover {
            background: #ff0000 !important;
            transform: translateX(-50%) scale(1.1) !important;
            box-shadow: 0 4px 12px rgba(255, 0, 0, 0.5) !important;
        }

        .${BUTTON_CLASS}:active {
            transform: translateX(-50%) scale(0.95) !important;
        }

        .${BUTTON_CLASS}:focus {
            outline: none !important;
            box-shadow: 0 0 0 3px rgba(255, 0, 0, 0.5), 0 2px 8px rgba(0, 0, 0, 0.4) !important;
        }

        .${BUTTON_CLASS}.${BUTTON_ADDED_CLASS} {
            background: #ff0000 !important;
            opacity: 1 !important;
            visibility: visible !important;
        }

        .${BUTTON_CLASS}.${BUTTON_ADDED_CLASS}:hover {
            background: #cc0000 !important;
        }

        .${BUTTON_CLASS} svg {
            width: 22px !important;
            height: 22px !important;
            fill: currentColor !important;
            pointer-events: none !important;
            transition: transform 0.2s ease !important;
        }

        .${BUTTON_CLASS}:hover svg {
            transform: scale(1.15) !important;
        }

        /* Show button on hover of thumbnail container */
        [${VIDEO_LINK_SELECTOR}]:hover .${BUTTON_CLASS},
        ytd-thumbnail:hover .${BUTTON_CLASS},
        ytd-playlist-thumbnail:hover .${BUTTON_CLASS},
        yt-thumbnail-view-model:hover .${BUTTON_CLASS},
        a#thumbnail:hover .${BUTTON_CLASS} {
            opacity: 1 !important;
            visibility: visible !important;
        }

        /* For Shorts - different container structure */
        ytd-reel-item-renderer:hover .${BUTTON_CLASS},
        ytd-rich-grid-slim-media:hover .${BUTTON_CLASS},
        ytm-shorts-lockup-view-model:hover .${BUTTON_CLASS} {
            opacity: 1 !important;
            visibility: visible !important;
        }

        /* Ensure thumbnail containers have relative positioning for absolute button */
        ytd-thumbnail,
        ytd-playlist-thumbnail,
        yt-thumbnail-view-model,
        a#thumbnail {
            position: relative !important;
        }

        /* Specific handling for Shorts thumbnail overlay */
        ytd-reel-item-renderer ytd-thumbnail,
        ytd-reel-item-renderer yt-thumbnail-view-model {
            position: relative !important;
        }
    `;

    document.head.appendChild(style);
}

/**
 * Attach navigation and visibility listeners
 */
function attachListeners() {
    const onNavigate = () => {
        if (location.href === lastUrl) {
            return;
        }

        lastUrl = location.href;
        scheduleRender('navigate', true);
    };

    const onVisibilityOrFocus = () => {
        if (document.hidden) {
            return;
        }
        scheduleRender('foreground-refresh', true);
    };

    document.addEventListener('yt-navigate-finish', onNavigate);
    window.addEventListener('popstate', onNavigate);
    document.addEventListener('visibilitychange', onVisibilityOrFocus);
    window.addEventListener('focus', onVisibilityOrFocus);
}

/**
 * Start mutation observer for new feed nodes
 */
function startMutationObserver() {
    if (mutationObserver || !document.body) {
        return;
    }

    mutationObserver = new MutationObserver((mutations) => {
        if (!isEnabled) {
            return;
        }

        if (location.href !== lastUrl) {
            lastUrl = location.href;
            scheduleRender('mutation-url', true);
        }

        let foundCandidate = false;

        for (const mutation of mutations) {
            if (mutation.type !== 'childList' || mutation.addedNodes.length === 0) {
                continue;
            }

            for (const node of mutation.addedNodes) {
                foundCandidate = collectCandidateContainers(node) || foundCandidate;
            }
        }

        if (foundCandidate) {
            scheduleRender('mutation');
        }
    });

    mutationObserver.observe(document.body, {
        childList: true,
        subtree: true
    });
}

/**
 * Collect renderer containers from an added node
 * @param {Node} node
 * @returns {boolean}
 */
function collectCandidateContainers(node) {
    if (!node || node.nodeType !== Node.ELEMENT_NODE) {
        return false;
    }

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

    return found;
}

/**
 * Debounced render scheduler
 * @param {string} reason
 * @param {boolean} [forceFullScan]
 */
function scheduleRender(reason, forceFullScan = false) {
    if (!isEnabled) {
        return;
    }

    if (forceFullScan) {
        // Also process all existing containers
        const allContainers = document.querySelectorAll(FEED_RENDERER_SELECTOR);
        for (const container of allContainers) {
            pendingContainers.add(container);
        }
    }

    if (renderTimer) {
        return;
    }

    renderTimer = setTimeout(() => {
        renderTimer = null;
        flushRenderQueue().catch((error) => {
            logger.error(`Render flush failed (${reason})`, error);
        });
    }, 120); // RENDER_DEBOUNCE_MS
}

/**
 * Flush pending render queue
 * @returns {Promise<void>}
 */
async function flushRenderQueue() {
    if (!isEnabled) {
        return;
    }

    const toProcess = new Set(pendingContainers);
    pendingContainers.clear();

    if (toProcess.size === 0) {
        return;
    }

    const batch = Array.from(toProcess);
    const chunkSize = 120;

    for (let i = 0; i < batch.length; i += chunkSize) {
        const slice = batch.slice(i, i + chunkSize);
        for (const container of slice) {
            decorateContainer(container);
        }
        await nextAnimationFrame();
    }
}

/**
 * Decorate a container with the watch later button
 * @param {Element} container
 */
function decorateContainer(container) {
    if (!container || !container.isConnected) {
        return;
    }

    const link = container.querySelector(VIDEO_LINK_SELECTOR);
    if (!link || !link.href) {
        return;
    }

    const videoId = extractVideoId(link.href);
    if (!isValidVideoId(videoId)) {
        return;
    }

    // Find the thumbnail element to attach the button to
    const thumbnail = findThumbnailElement(container);
    if (!thumbnail) {
        return;
    }

    // Check if button already exists for this video
    const existingButton = thumbnail.querySelector(`.${BUTTON_CLASS}[data-video-id="${videoId}"]`);
    if (existingButton) {
        return;
    }

    // Create the watch later button
    const button = createWatchLaterButton(videoId);

    // Add to thumbnail
    thumbnail.style.position = 'relative';
    thumbnail.appendChild(button);
}

/**
 * Find the thumbnail element in a container
 * @param {Element} container
 * @returns {Element|null}
 */
function findThumbnailElement(container) {
    // Try various thumbnail selectors in order of preference
    const selectors = [
        'ytd-thumbnail',
        'ytd-playlist-thumbnail',
        'yt-thumbnail-view-model',
        'a#thumbnail',
        '#thumbnail'
    ];

    for (const selector of selectors) {
        const thumb = container.querySelector(selector);
        if (thumb) {
            return thumb;
        }
    }

    // Fallback: look for any element containing an image
    const imgContainer = container.querySelector('a[href*="/watch?v="] img, a[href*="/shorts/"] img');
    if (imgContainer) {
        return imgContainer.closest('a') || imgContainer.parentElement;
    }

    return null;
}

/**
 * Create the watch later button element
 * @param {string} videoId
 * @returns {HTMLButtonElement}
 */
function createWatchLaterButton(videoId) {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = BUTTON_CLASS;
    button.setAttribute('data-video-id', videoId);
    button.setAttribute('aria-label', 'Add to Watch later');
    button.setAttribute('title', 'Add to Watch later');

    // Watch Later icon (clock-like icon with plus)
    button.innerHTML = `
        <svg viewBox="0 0 24 24" xmlns="http://www.w3.org/2000/svg">
            <path d="M11.99 2C6.47 2 2 6.48 2 12s4.47 10 9.99 10C17.52 22 22 17.52 22 12S17.52 2 11.99 2zM12 20c-4.42 0-8-3.58-8-8s3.58-8 8-8 8 3.58 8 8-3.58 8-8 8zm.5-13H11v6l5.25 3.15.75-1.23-4.5-2.67z"/>
        </svg>
    `;

    // Add click handler
    button.addEventListener('click', async (event) => {
        event.preventDefault();
        event.stopPropagation();

        await handleWatchLaterClick(button, videoId);
    });

    return button;
}

/**
 * Handle watch later button click
 * @param {HTMLButtonElement} button
 * @param {string} videoId
 */
async function handleWatchLaterClick(button, videoId) {
    if (!VIDEO_ID_PATTERN.test(videoId)) {
        logger.warn('Invalid video ID for watch later:', videoId);
        return;
    }

    // Visual feedback - disable button during request
    button.disabled = true;
    button.style.opacity = '0.7';
    button.style.pointerEvents = 'none';

    try {
        // Use the playlist bridge to add to Watch Later (WL playlist)
        const response = await bridgeClient.sendRequest(ACTIONS.ADD_TO_PLAYLISTS, {
            videoIds: [videoId],
            playlistIds: [WATCH_LATER_PLAYLIST_ID],
            playlistTitles: ['Watch later']
        });

        const successCount = Number(response?.successCount) || 0;

        if (successCount > 0) {
            // Mark as added
            button.classList.add(BUTTON_ADDED_CLASS);
            button.setAttribute('aria-label', 'Added to Watch later');
            button.setAttribute('title', 'Added to Watch later');

            // Update icon to checkmark
            button.innerHTML = `
                <svg viewBox="0 0 24 24" xmlns="http://www.w3.org/2000/svg">
                    <path d="M9 16.17L4.83 12l-1.42 1.41L9 19 21 7l-1.41-1.41L9 16.17z"/>
                </svg>
            `;

            // Show toast notification
            showToast(`Added to Watch later`);
        } else {
            // Show error
            showToast(`Failed to add to Watch later`, 'error');
            button.disabled = false;
            button.style.opacity = '';
            button.style.pointerEvents = '';
        }
    } catch (error) {
        logger.error('Failed to add to Watch later:', error);
        showToast(`Error: ${error.message}`, 'error');
        button.disabled = false;
        button.style.opacity = '';
        button.style.pointerEvents = '';
    }
}

/**
 * Show a toast notification via the main world bridge
 * @param {string} message
 * @param {'info'|'success'|'error'} [type]
 */
function showToast(message, type = 'info') {
    // Send to main world via postMessage for native toast
    window.postMessage({
        source: 'yt-commander',
        type: 'YT_COMMANDER_PLAYLIST_BRIDGE_REQUEST',
        action: 'SHOW_NATIVE_TOAST',
        message,
        kind: type
    }, '*');
}

/**
 * Yield to browser between render chunks
 * @returns {Promise<void>}
 */
function nextAnimationFrame() {
    return new Promise((resolve) => requestAnimationFrame(() => resolve()));
}

/**
 * Enable the watch later button feature
 */
export function enable() {
    if (isEnabled) {
        return;
    }
    isEnabled = true;
    startMutationObserver();
    scheduleRender('enable', true);
}

/**
 * Disable the watch later button feature
 */
export function disable() {
    if (!isEnabled) {
        return;
    }
    isEnabled = false;
    if (mutationObserver) {
        mutationObserver.disconnect();
        mutationObserver = null;
    }
    // Remove all buttons
    document.querySelectorAll(`.${BUTTON_CLASS}`).forEach(btn => btn.remove());
}

/**
 * Cleanup
 */
export function cleanup() {
    if (renderTimer) {
        clearTimeout(renderTimer);
        renderTimer = null;
    }
    if (mutationObserver) {
        mutationObserver.disconnect();
        mutationObserver = null;
    }
    // Remove all buttons
    document.querySelectorAll(`.${BUTTON_CLASS}`).forEach(btn => btn.remove());
    pendingContainers.clear();
    isInitialized = false;
}

// Make available globally for debugging
window.ytCommanderWatchLaterButton = {
    init: initWatchLaterButton,
    enable,
    disable,
    cleanup
};