import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';

const script = readFileSync(new URL(
  '../composeApp/src/androidMain/assets/login-frame-layout.js', import.meta.url
), 'utf8');

// Synthetic top-level boxes only. No third-party content, network calls or challenge interactions.
function fixture(origin = 'https://linux.do') {
  const callbacks = new Map();
  const observers = [];
  const frames = [];
  const body = {};
  const window = {
    addEventListener: (name, fn) => callbacks.set(name, fn),
    visualViewport: { height: 713, scale: 1, addEventListener() {} }
  };
  let pending;
  const context = vm.createContext({
    location: { origin }, window, document: { body, querySelectorAll: () => frames },
    CSS: { supports: () => true }, URL, URLSearchParams, innerHeight: 713, innerWidth: 360,
    getComputedStyle: el => ({ translate: el.style.translate || 'none' }),
    requestAnimationFrame: fn => { pending = fn; },
    MutationObserver: class {
      constructor(fn) { observers.push(fn); }
      disconnect() {}
      observe() {}
    }
  });
  const install = () => vm.runInContext(script, context);
  const draw = () => { const fn = pending; pending = undefined; fn?.(); };
  const panel = {
    parentElement: body, top: -76, height: 412,
    style: { transform: 'translateX(-50%)', removeProperty(key) { delete this[key]; } },
    getBoundingClientRect() {
      const top = this.top + (Number.parseFloat(this.style.translate?.split(' ')[1]) || 0);
      return { top, bottom: top + this.height, left: 15, right: 345, width: 330, height: this.height };
    }
  };
  install();
  draw();
  function mount(src = 'https://newassets.hcaptcha.com/test#frame=challenge&id=fixture') {
    frames.push({ src, parentElement: panel, getBoundingClientRect: () => panel.getBoundingClientRect(),
      get contentDocument() { throw Error('unexpected frame access'); } });
    observers.forEach(fn => fn());
    draw();
  }
  function resize(height) {
    window.visualViewport.height = context.innerHeight = height;
    callbacks.get('resize')?.();
    draw();
  }
  return { panel, mount, resize, install, observers };
}

test('late floating frame with a negative top is moved completely inside the login viewport', () => {
  const {panel, mount, resize, install, observers} = fixture();
  mount();
  assert.equal(panel.getBoundingClientRect().top, 8);
  assert.ok(panel.getBoundingClientRect().bottom <= 713);
  assert.equal(panel.style.transform, 'translateX(-50%)');
  const count = observers.length;
  install();
  assert.equal(observers.length, count);
  resize(713);
  assert.equal(panel.getBoundingClientRect().top, 8);
  panel.top = 20;
  resize(864);
  assert.equal(panel.style.translate, undefined);
  assert.equal(panel.getBoundingClientRect().top, 20);
});

test('too tall for the keyboard viewport, then fits after expansion without reloading', () => {
  const {panel, mount, resize} = fixture();
  panel.height = 800;
  mount();
  assert.equal(panel.style.translate, undefined);
  resize(864);
  assert.ok(panel.getBoundingClientRect().top >= 0);
  assert.ok(panel.getBoundingClientRect().bottom <= 864);
});

test('login-only adjustment leaves checkboxes, foreign frames, site translations and normal positions intact', () => {
  const external = fixture('https://other.invalid');
  external.mount();
  assert.equal(external.panel.style.translate, undefined);
  for (const src of ['https://hcaptcha.com/#frame=checkbox', 'https://not-hcaptcha.com/#frame=challenge']) {
    const {panel, mount} = fixture();
    mount(src);
    assert.equal(panel.style.translate, undefined);
  }
  const translated = fixture();
  translated.panel.style.translate = '0px 4px';
  translated.mount();
  assert.equal(translated.panel.style.translate, '0px 4px');
  const normal = fixture();
  normal.panel.top = 18;
  normal.mount();
  assert.equal(normal.panel.style.translate, undefined);
});
