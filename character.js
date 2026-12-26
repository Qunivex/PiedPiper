// character.js — the PiedPiper character (Feature 4).
// Content script. Attaches window.PP.character with a single setState(name).
//
// ORIGINAL ART: a cartoon Pied Piper — pointed feathered cap, motley ("pied") two-tone
// outfit, and a little pipe/flute. All art lives behind this one render layer (the SVG
// string + its CSS), so a real sprite sheet or Lottie file can replace it later without
// touching any logic — only mount()/setState() are part of the contract.
//
// NOTE: this is original artwork (no third-party/stock assets), so it ships freely with
// the extension. To use a licensed illustration instead, replace SVG + CSS below.
//
// States: idle, walking, thinking, talking, pointing, covering-eyes, minimized.
(function () {
  const PP = (window.PP = window.PP || {});

  // Authoritative art. A copy lives in assets/piedpiper.svg for designers.
  const SVG = `
<svg class="pp-char-svg" viewBox="0 0 120 140" xmlns="http://www.w3.org/2000/svg" aria-hidden="true">
  <g class="pp-body">
    <ellipse class="pp-shadow" cx="60" cy="134" rx="24" ry="5"/>

    <g class="pp-legs">
      <rect class="pp-leg pp-leg-l" x="48" y="104" width="9" height="22" rx="4"/>
      <rect class="pp-leg pp-leg-r" x="63" y="104" width="9" height="22" rx="4"/>
    </g>

    <g class="pp-arm pp-arm-l"><rect x="20" y="60" width="9" height="32" rx="4.5"/></g>
    <g class="pp-arm pp-arm-r"><rect x="91" y="60" width="9" height="32" rx="4.5"/></g>

    <!-- motley ("pied") tunic: two colored halves -->
    <path class="pp-tunic-l" d="M60 55 L42 56 Q30 58 30 78 L31 100 Q32 111 44 111 L60 111 Z"/>
    <path class="pp-tunic-r" d="M60 55 L78 56 Q90 58 90 78 L89 100 Q88 111 76 111 L60 111 Z"/>
    <rect class="pp-belt" x="31" y="92" width="58" height="7" rx="3"/>
    <circle class="pp-buckle" cx="60" cy="95.5" r="3"/>

    <!-- the pipe / flute -->
    <g class="pp-pipe">
      <rect class="pp-pipe-body" x="40" y="82" width="44" height="7" rx="3.5"/>
      <rect class="pp-pipe-mouth" x="36" y="80.5" width="6" height="10" rx="2"/>
      <circle class="pp-pipe-hole" cx="52" cy="85.5" r="1.3"/>
      <circle class="pp-pipe-hole" cx="60" cy="85.5" r="1.3"/>
      <circle class="pp-pipe-hole" cx="68" cy="85.5" r="1.3"/>
    </g>

    <!-- head -->
    <circle class="pp-head-base" cx="60" cy="44" r="19"/>
    <g class="pp-face">
      <circle class="pp-eye pp-eye-l" cx="52" cy="44" r="5.5"/>
      <circle class="pp-eye pp-eye-r" cx="68" cy="44" r="5.5"/>
      <circle class="pp-pupil pp-pupil-l" cx="53" cy="45" r="2.4"/>
      <circle class="pp-pupil pp-pupil-r" cx="69" cy="45" r="2.4"/>
      <path class="pp-mouth" d="M53 53 Q60 59 67 53"/>
      <circle class="pp-cheek pp-cheek-l" cx="45" cy="52" r="3.5"/>
      <circle class="pp-cheek pp-cheek-r" cx="75" cy="52" r="3.5"/>
    </g>

    <!-- pointed cap + feather -->
    <g class="pp-hat">
      <path class="pp-hat-cap" d="M39 28 Q50 4 74 5 Q86 6 83 14 L60 27 Z"/>
      <ellipse class="pp-hat-brim" cx="60" cy="27" rx="23" ry="6"/>
    </g>
    <g class="pp-feather">
      <path class="pp-feather-plume" d="M77 11 Q90 6 99 3 Q90 9 85 16 Q81 12 77 11 Z"/>
    </g>

    <!-- hands raised to cover the eyes (hidden until covering-eyes) -->
    <g class="pp-hands">
      <circle class="pp-hand pp-hand-l" cx="52" cy="44" r="10"/>
      <circle class="pp-hand pp-hand-r" cx="68" cy="44" r="10"/>
    </g>

    <!-- thinking dots -->
    <g class="pp-think">
      <circle cx="92" cy="40" r="3"/><circle cx="100" cy="32" r="4"/><circle cx="110" cy="23" r="5.5"/>
    </g>
  </g>
</svg>`;

  const CSS = `
.pp-char { width: 100%; height: 100%; display: block; }
.pp-char-svg { width: 100%; height: 100%; overflow: visible; display: block; }

/* motley palette — alternating purple/gold = "pied" */
.pp-tunic-l { fill: #6c5ce7; }
.pp-tunic-r { fill: #ffd166; }
.pp-belt { fill: #4a3f8f; }
.pp-buckle { fill: #ffe9a8; }
.pp-arm-l rect { fill: #ffd166; }
.pp-arm-r rect { fill: #6c5ce7; }
.pp-leg-l { fill: #ffd166; }
.pp-leg-r { fill: #6c5ce7; }

.pp-head-base { fill: #f7c9a3; }
.pp-eye { fill: #ffffff; }
.pp-pupil { fill: #2d2350; }
.pp-mouth { stroke: #2d2350; stroke-width: 3; fill: none; stroke-linecap: round; }
.pp-cheek { fill: #ff7aa2; opacity: .5; }

.pp-hat-cap { fill: #6c5ce7; }
.pp-hat-brim { fill: #4a3f8f; }
.pp-feather-plume { fill: #ff5d8f; }

.pp-pipe-body, .pp-pipe-mouth { fill: #b5793b; }
.pp-pipe-hole { fill: #3a2a17; }

.pp-shadow { fill: rgba(0,0,0,.18); }
.pp-hand { fill: #f0b890; }
.pp-hands, .pp-think { opacity: 0; }
.pp-think circle { fill: #b8b0e8; }

/* Pin transform-box so transform-origin values are in SVG viewBox (user) space. */
.pp-body, .pp-arm-l, .pp-arm-r, .pp-leg-l, .pp-leg-r, .pp-mouth, .pp-feather, .pp-pipe, .pp-hat { transform-box: view-box; }
.pp-body { transform-origin: 60px 80px; }
.pp-arm-l { transform-origin: 24px 62px; }
.pp-arm-r { transform-origin: 96px 62px; }
.pp-leg-l { transform-origin: 52px 106px; }
.pp-leg-r { transform-origin: 67px 106px; }
.pp-mouth { transform-origin: 60px 54px; }
.pp-feather { transform-origin: 78px 12px; }
.pp-pipe { transform-origin: 62px 85px; }
.pp-hat { transform-origin: 60px 26px; }

/* IDLE — gentle bob + a lazily swaying feather */
.pp-char[data-pp-state="idle"] .pp-body { animation: pp-bob 2.4s ease-in-out infinite; }
.pp-char[data-pp-state="idle"] .pp-feather { animation: pp-feather 3s ease-in-out infinite; }
@keyframes pp-bob { 0%,100% { transform: translateY(0); } 50% { transform: translateY(-4px); } }
@keyframes pp-feather { 0%,100% { transform: rotate(-7deg); } 50% { transform: rotate(9deg); } }

/* WALKING — quick bob, swinging legs, a wiggling feather */
.pp-char[data-pp-state="walking"] .pp-body { animation: pp-bob 0.5s ease-in-out infinite; }
.pp-char[data-pp-state="walking"] .pp-leg-l { animation: pp-step 0.5s ease-in-out infinite; }
.pp-char[data-pp-state="walking"] .pp-leg-r { animation: pp-step 0.5s ease-in-out infinite reverse; }
.pp-char[data-pp-state="walking"] .pp-feather { animation: pp-feather 0.55s ease-in-out infinite; }
@keyframes pp-step { 0%,100% { transform: rotate(-16deg); } 50% { transform: rotate(16deg); } }

/* THINKING — tilt + pulsing dots */
.pp-char[data-pp-state="thinking"] .pp-body { transform: rotate(-4deg); }
.pp-char[data-pp-state="thinking"] .pp-think { opacity: 1; animation: pp-think 1.2s ease-in-out infinite; }
@keyframes pp-think { 0%,100% { opacity: .3; } 50% { opacity: 1; } }

/* TALKING — mouth flaps and the pipe bobs along */
.pp-char[data-pp-state="talking"] .pp-mouth { animation: pp-talk .35s ease-in-out infinite; }
.pp-char[data-pp-state="talking"] .pp-pipe { animation: pp-pipebob .5s ease-in-out infinite; }
@keyframes pp-talk { 0%,100% { transform: scaleY(1); } 50% { transform: scaleY(1.8); } }
@keyframes pp-pipebob { 0%,100% { transform: translateY(0); } 50% { transform: translateY(-2px); } }

/* POINTING — right arm extends/waggles and the pipe lifts to point the way */
.pp-char[data-pp-state="pointing"] .pp-arm-r { animation: pp-point 1s ease-in-out infinite; }
.pp-char[data-pp-state="pointing"] .pp-pipe { animation: pp-pipe-point 1s ease-in-out infinite; }
@keyframes pp-point { 0%,100% { transform: rotate(118deg); } 50% { transform: rotate(140deg); } }
@keyframes pp-pipe-point { 0%,100% { transform: rotate(-20deg) translateX(5px); } 50% { transform: rotate(-32deg) translateX(8px); } }

/* COVERING EYES — hands up, eyes hidden, cap dips bashfully */
.pp-char[data-pp-state="covering-eyes"] .pp-hands { opacity: 1; }
.pp-char[data-pp-state="covering-eyes"] .pp-eye,
.pp-char[data-pp-state="covering-eyes"] .pp-pupil { opacity: 0; }
.pp-char[data-pp-state="covering-eyes"] .pp-arm-l { transform: rotate(150deg); }
.pp-char[data-pp-state="covering-eyes"] .pp-arm-r { transform: rotate(-150deg); }
.pp-char[data-pp-state="covering-eyes"] .pp-hat { transform: translateY(3px) rotate(-6deg); }

/* MINIMIZED — compact, limbs tucked */
.pp-char[data-pp-state="minimized"] .pp-legs,
.pp-char[data-pp-state="minimized"] .pp-arm { opacity: 0; }
`;

  let rootEl = null;
  let current = "idle";

  function ensureStyle(container) {
    const rootNode = container.getRootNode ? container.getRootNode() : document;
    // ShadowRoot (nodeType 11) or document head.
    const host = rootNode && rootNode.nodeType === 11 ? rootNode : document.head || document.documentElement;
    if (host.querySelector && host.querySelector("style[data-pp-char-style]")) return;
    const style = document.createElement("style");
    style.setAttribute("data-pp-char-style", "");
    style.textContent = CSS;
    host.appendChild(style);
  }

  function mount(container) {
    container.innerHTML = "";
    const wrap = document.createElement("div");
    wrap.className = "pp-char";
    wrap.setAttribute("data-pp-state", "idle");
    wrap.innerHTML = SVG;
    container.appendChild(wrap);
    ensureStyle(container);
    rootEl = wrap;
    current = "idle";
    return wrap;
  }

  function setState(name) {
    if (!rootEl) return;
    current = name;
    rootEl.setAttribute("data-pp-state", name);
  }

  PP.character = { mount, setState, getState: () => current };
})();
