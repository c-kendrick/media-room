const lampPositions = Array.from({ length: 30 }, (_, index) => index);

export function ChristmasLights() {
  return <span className="christmas-lights" aria-hidden="true">
    {lampPositions.map((position) => <span key={position} />)}
  </span>;
}

export function ChristmasHat() {
  return <span className="christmas-hat" aria-hidden="true"><span /></span>;
}
