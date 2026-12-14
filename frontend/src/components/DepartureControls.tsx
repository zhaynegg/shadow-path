import TimeSlider from './controls/TimeSlider'

type Props = {
    time: string
    // Every stop the slider has, from the manifest.
    times: string[]
    mode: 'now' | 'planned'
    open: boolean
    onToggle: () => void
    onPick: (time: string) => void
    onUseNow: () => void
}

// "Leaving now" by default; "Choose time" opens the slider for a planned walk.
export default function DepartureControls({ time, times, mode, open, onToggle, onPick, onUseNow }: Props) {
    return (
        <section className="departure-controls" aria-label="Departure">
            <div className="departure-now">
                <span className="departure-label">{mode === 'now' ? 'Leaving now' : 'Scheduled departure'}</span>
                <strong className="departure-clock">{time}</strong>
                <button className="btn departure-toggle" aria-expanded={open}
                    aria-controls="departure-editor" onClick={onToggle}>
                    {open ? 'Done' : 'Choose time'}
                </button>
            </div>
            {open && <div className="departure-editor" id="departure-editor">
                <TimeSlider labels={times} value={Math.max(0, times.indexOf(time))}
                    onChange={index => onPick(times[index])} />
                <div className="departure-editor-actions">
                    <button className="btn" onClick={onUseNow}>
                        Use current time
                    </button>
                </div>
            </div>}
        </section>
    )
}
