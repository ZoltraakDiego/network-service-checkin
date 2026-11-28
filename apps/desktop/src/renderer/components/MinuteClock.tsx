import { useState } from "react";

export function MinuteClock({ time }: { time: string }) {
  const [motion, setMotion] = useState({ time, previous: time });
  if (motion.time !== time) setMotion({ time, previous: motion.time });

  return (
    <time className="minute-clock" dateTime={time} aria-label={`当前时间 ${time}`}>
      {Array.from(time, (digit, index) => digit === ":" ? (
        <span className="minute-clock-colon" key={index} aria-hidden="true">:</span>
      ) : (
        <span className="minute-clock-digit" key={index} aria-hidden="true">
          <span className="minute-clock-glyph">{digit}</span>
          {motion.previous[index] !== digit && (
            <span className="minute-clock-motion" key={time}>
              <span className="minute-clock-half old-lower"><span className="minute-clock-glyph">{motion.previous[index]}</span></span>
              <span className="minute-clock-half old-upper"><span className="minute-clock-glyph">{motion.previous[index]}</span></span>
              <span className="minute-clock-half new-lower"><span className="minute-clock-glyph">{digit}</span></span>
            </span>
          )}
        </span>
      ))}
    </time>
  );
}
