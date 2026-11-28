import { useState } from "react";

export function FlipClock({ time }: { time: string }) {
  const [motion, setMotion] = useState({ time, previous: time });
  if (motion.time !== time) setMotion({ time, previous: motion.time });

  return (
    <time className="flip-clock" dateTime={time} aria-label={`当前时间 ${time}`}>
      {Array.from(time, (digit, index) => digit === ":" ? (
        <span className="flip-clock-colon" key={index} aria-hidden="true">:</span>
      ) : (
        <span className={`flip-clock-digit${index > 5 ? " flip-clock-second" : ""}`} key={index} aria-hidden="true">
          <span className="flip-clock-glyph">{digit}</span>
          {motion.previous[index] !== digit && (
            <span className="flip-clock-motion" key={time}>
              <span className="flip-clock-half old-lower"><span className="flip-clock-glyph">{motion.previous[index]}</span></span>
              <span className="flip-clock-half old-upper"><span className="flip-clock-glyph">{motion.previous[index]}</span></span>
              <span className="flip-clock-half new-lower"><span className="flip-clock-glyph">{digit}</span></span>
            </span>
          )}
        </span>
      ))}
    </time>
  );
}
