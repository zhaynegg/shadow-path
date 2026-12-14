import type { IControl } from 'maplibre-gl'

/**
 * The 2D / 3D switch, as a MapLibre control so it sits in the same group and
 * style as the zoom buttons. It only reports clicks: React owns whether 3D is
 * on, and tells the button through `show`.
 */
export class ViewControl implements IControl {
    private container: HTMLDivElement | null = null
    private button: HTMLButtonElement | null = null
    private readonly onToggle: () => void

    constructor(onToggle: () => void) {
        this.onToggle = onToggle
    }

    onAdd(): HTMLElement {
        this.container = document.createElement('div')
        this.container.className = 'maplibregl-ctrl maplibregl-ctrl-group'
        this.button = document.createElement('button')
        this.button.type = 'button'
        this.button.className = 'view-toggle'
        this.button.addEventListener('click', this.onToggle)
        this.container.append(this.button)
        this.show(false)
        return this.container
    }

    onRemove(): void {
        this.button?.removeEventListener('click', this.onToggle)
        this.container?.remove()
        this.container = null
        this.button = null
    }

    /** The label names what a click switches to, not what is on screen. */
    show(threeD: boolean): void {
        if (!this.button) return
        this.button.textContent = threeD ? '2D' : '3D'
        this.button.title = threeD ? 'Show the flat map' : 'Show buildings in 3D'
        this.button.setAttribute('aria-label', this.button.title)
        this.button.setAttribute('aria-pressed', String(threeD))
    }
}
