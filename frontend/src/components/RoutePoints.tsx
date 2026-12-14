import type { LatLon } from '../api/client'

type Props = {
    points: LatLon[]
    // Names for points that came from a search or a place icon, keyed by
    // JSON.stringify(point). A point picked on bare map shows its coordinates.
    names: Partial<Record<string, string>>
}

// The From and To rows at the top of the planner. The row waiting for the next
// pick is highlighted, so a reader always knows what a click will set.
export default function RoutePoints({ points, names }: Props) {
    return (
        <div className="route-points">
            {[0, 1].map(index => {
                const point = points[index]
                return <div className={`route-point${points.length === index ? ' is-next' : ''}`} key={index}>
                    <span className={`pin pin-${index === 0 ? 'a' : 'b'}`}>{index === 0 ? 'A' : 'B'}</span>
                    <div className="point-copy">
                        <span className="point-label">{index === 0 ? 'From' : 'To'}</span>
                        <span className="point-value">{point
                            ? names[JSON.stringify(point)] ?? `${point[0].toFixed(4)}, ${point[1].toFixed(4)}`
                            : index === 0 ? 'Choose a starting point' : 'Choose a destination'}</span>
                    </div>
                </div>
            })}
        </div>
    )
}
