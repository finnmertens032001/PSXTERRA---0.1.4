/**
 * Retro late-90s / early-2000s PS1/PC chopping durability bar + tiny center reticle.
 * Iron/slate double-bevel pixel border inspired by MediEvil, Mu Online S2-S5, and Max Payne.
 */

export interface ChopBarState {
  label: string;
  hp: number;
  maxHp: number;
  /** Remaining durability ratio [0..1] (1 = fresh, 0 = broken). */
  remainingRatio: number;
}

export class ChopProgressBar {
  private readonly root: HTMLElement;
  private readonly titleEl: HTMLElement;
  private readonly countEl: HTMLElement;
  private readonly fillEl: HTMLElement;
  private readonly flashEl: HTMLElement;
  private readonly reticle: HTMLElement;
  private flashTimer = 0;
  private visible = false;

  constructor(parent: HTMLElement) {
    // Minimal 3px retro center pixel dot for accurate aiming at thin trees, logs, and stumps
    this.reticle = document.createElement('div');
    this.reticle.className = 'hidden pointer-events-none fixed left-1/2 top-1/2 z-20 -translate-x-1/2 -translate-y-1/2';
    this.reticle.style.width = '4px';
    this.reticle.style.height = '4px';
    this.reticle.style.backgroundColor = 'rgba(232, 236, 240, 0.55)';
    this.reticle.style.border = '1px solid rgba(10, 12, 16, 0.85)';
    this.reticle.style.imageRendering = 'pixelated';
    this.reticle.style.transition = 'background-color 80ms linear, transform 80ms linear';

    // Iron/slate beveled chopping progress bar just below center crosshair
    this.root = document.createElement('div');
    this.root.className = 'hidden pointer-events-none fixed left-1/2 z-20 -translate-x-1/2 select-none';
    this.root.style.top = '57%';
    this.root.style.width = '164px';
    this.root.style.padding = '3px';
    this.root.style.background = '#14171d';
    this.root.style.border = '2px solid #090b0f';
    this.root.style.boxShadow =
      'inset 1px 1px 0 #7b8594, inset -1px -1px 0 #2d333d, 0 2px 0 rgba(0,0,0,0.85)';
    this.root.style.imageRendering = 'pixelated';

    const header = document.createElement('div');
    header.className = 'flex items-center justify-between px-0.5 pb-[2px] font-mono text-[9px] font-bold uppercase leading-none tracking-[0.14em]';
    header.style.textShadow = '1px 1px 0 #050608';

    this.titleEl = document.createElement('span');
    this.titleEl.style.color = '#d9ccb2';
    this.titleEl.textContent = 'TREE';

    this.countEl = document.createElement('span');
    this.countEl.style.color = '#f0d8a8';
    this.countEl.textContent = '0/0';

    header.append(this.titleEl, this.countEl);

    const track = document.createElement('div');
    track.className = 'relative w-full overflow-hidden';
    track.style.height = '10px';
    track.style.background = '#090b0f';
    track.style.border = '1px solid #2c3340';
    track.style.boxShadow = 'inset 0 1px 0 rgba(0,0,0,0.9)';

    this.fillEl = document.createElement('div');
    this.fillEl.className = 'h-full';
    this.fillEl.style.width = '100%';
    this.fillEl.style.background = 'linear-gradient(180deg, #f3c45d 0%, #d48628 52%, #8e3b14 100%)';
    this.fillEl.style.boxShadow = 'inset 0 1px 0 #ffe4a3';

    // Crisp retro segment notch overlay
    const notches = document.createElement('div');
    notches.className = 'pointer-events-none absolute inset-0';
    notches.style.backgroundImage =
      'repeating-linear-gradient(90deg, transparent 0px, transparent 13px, rgba(9,11,15,0.68) 13px, rgba(9,11,15,0.68) 15px)';

    this.flashEl = document.createElement('div');
    this.flashEl.className = 'pointer-events-none absolute inset-0';
    this.flashEl.style.background = '#fff2c9';
    this.flashEl.style.opacity = '0';

    track.append(this.fillEl, notches, this.flashEl);
    this.root.append(header, track);
    parent.append(this.reticle, this.root);
  }

  setReticleVisible(visible: boolean): void {
    this.reticle.classList.toggle('hidden', !visible);
  }

  setReticleHighlight(active: 'none' | 'chop' | 'torch'): void {
    if (active === 'chop') {
      this.reticle.style.backgroundColor = '#f4c76b';
      this.reticle.style.transform = 'translate(-50%, -50%) scale(1.25)';
    } else if (active === 'torch') {
      this.reticle.style.backgroundColor = '#ff8e3a';
      this.reticle.style.transform = 'translate(-50%, -50%) scale(1.25)';
    } else {
      this.reticle.style.backgroundColor = 'rgba(232, 236, 240, 0.55)';
      this.reticle.style.transform = 'translate(-50%, -50%) scale(1)';
    }
  }

  show(state: ChopBarState, pulseHit = false): void {
    const ratio = Math.max(0, Math.min(1, state.remainingRatio));
    this.titleEl.textContent = state.label.toUpperCase();
    this.countEl.textContent = `${state.hp}/${state.maxHp}`;
    this.fillEl.style.width = `${Math.round(ratio * 100)}%`;

    // Amber-gold when healthy -> fiery orange-crimson as it nears breaking
    if (ratio > 0.55) {
      this.fillEl.style.background = 'linear-gradient(180deg, #f3c45d 0%, #d48628 52%, #8e3b14 100%)';
      this.fillEl.style.boxShadow = 'inset 0 1px 0 #ffe4a3';
    } else if (ratio > 0.28) {
      this.fillEl.style.background = 'linear-gradient(180deg, #f09541 0%, #c9561a 52%, #75220d 100%)';
      this.fillEl.style.boxShadow = 'inset 0 1px 0 #ffd099';
    } else {
      this.fillEl.style.background = 'linear-gradient(180deg, #e5583a 0%, #a82218 52%, #590d0b 100%)';
      this.fillEl.style.boxShadow = 'inset 0 1px 0 #ffa58f';
    }

    if (pulseHit) {
      this.flashTimer = 0.095;
      this.flashEl.style.opacity = '0.82';
    }
    if (!this.visible) {
      this.visible = true;
      this.root.classList.remove('hidden');
    }
  }

  hide(): void {
    if (!this.visible) return;
    this.visible = false;
    this.flashTimer = 0;
    this.flashEl.style.opacity = '0';
    this.root.classList.add('hidden');
  }

  tick(dt: number): void {
    if (this.flashTimer > 0) {
      this.flashTimer = Math.max(0, this.flashTimer - dt);
      this.flashEl.style.opacity = this.flashTimer > 0 ? String((this.flashTimer / 0.095) * 0.82) : '0';
    }
  }

  dispose(): void {
    this.reticle.remove();
    this.root.remove();
  }
}
