// Login only. Move a clipped floating panel as a unit. Never access the frame document.
(() => {
    if (location.origin !== 'https://linux.do' || window.__lindoLoginLayout || !document.body) return;
    if (!CSS.supports('translate', '0px 1px')) return;
    window.__lindoLoginLayout = true;
    const offsets = new Map();
    let scheduled = false;
    function schedule() {
        if (scheduled) return;
        scheduled = true;
        requestAnimationFrame(layout);
    }
    const positions = new MutationObserver(schedule);
    function layout() {
        scheduled = false;
        positions.disconnect();
        const visible = new Set();
        const height = Math.min(innerHeight, window.visualViewport?.height || innerHeight);
        for (const frame of document.querySelectorAll('iframe[src*="hcaptcha.com"]')) {
            let url;
            try { url = new URL(frame.src); } catch { continue; }
            if (url.protocol !== 'https:' || !/(^|\.)hcaptcha\.com$/.test(url.hostname) ||
                new URLSearchParams(url.hash.slice(1)).get('frame') !== 'challenge') continue;
            const rect = frame.getBoundingClientRect();
            let panel = frame;
            for (let node = frame; node && node !== document.body; node = node.parentElement) {
                positions.observe(node, {attributes:true, attributeFilter:['style', 'class', 'hidden']});
                const box = node.getBoundingClientRect();
                if (Math.abs(box.width - rect.width) <= 16 && Math.abs(box.height - rect.height) <= 16)
                    panel = node;
            }
            if (rect.width < 150 || rect.height < 150 || rect.right <= 0 || rect.left >= innerWidth ||
                rect.bottom <= 0 || rect.height > height || window.visualViewport?.scale > 1.01) continue;
            // Preserve site transforms. Recompute from the unshifted position after IME / orientation changes.
            const old = offsets.get(panel) || 0;
            if (!old && getComputedStyle(panel).translate !== 'none') continue;
            const top = rect.top - old;
            if (top >= 0) continue;
            const shift = Math.ceil(-top + Math.min(8, (height - rect.height) / 2));
            visible.add(panel);
            if (shift !== old) {
                panel.style.translate = '0px ' + shift + 'px';
                offsets.set(panel, shift);
            }
        }
        for (const [panel] of offsets) {
            if (visible.has(panel)) continue;
            panel.style.removeProperty('translate');
            offsets.delete(panel);
        }
    }
    new MutationObserver(schedule).observe(document.body, {
        childList:true, subtree:true, attributes:true, attributeFilter:['src']
    });
    window.addEventListener('resize', schedule);
    window.visualViewport?.addEventListener('resize', schedule);
    schedule();
})();
