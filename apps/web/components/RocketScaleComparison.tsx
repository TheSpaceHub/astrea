"use client";
/**
 * True-scale height comparison of the selectable vehicles, for dark backgrounds.
 * Click a silhouette to select that vehicle. Owner: W1.
 */
import type { RocketId } from "@/data/rocketsData";
import { ROCKET_EXTENT, RocketIllustration } from "./RocketIllustrations";
import s from "./RocketScaleComparison.module.css";

export interface ScaleItem {
  id: RocketId;
  /** Short label under the silhouette. */
  label: string;
  name: string;
}

interface Props {
  items: ScaleItem[];
  activeId: RocketId;
  onPick(id: RocketId): void;
  /** Top of the height axis, metres. */
  scaleM?: number;
  className?: string;
}

export function RocketScaleComparison({ items, activeId, onPick, scaleM = 125, className }: Props) {
  const ticks = Array.from({ length: Math.floor(scaleM / 25) + 1 }, (_, i) => i * 25);
  return (
    <div className={`${s.root} ${className ?? ""}`}>
      <div className={s.head}>
        <span className={s.title}>Scale comparison</span>
        <span className={s.unit}>height · m</span>
      </div>
      <div className={s.plot}>
        <div className={s.axis}>
          {ticks.map((t) => (
            <span key={t} className={s.tick} style={{ bottom: `${(t / scaleM) * 100}%` }}>
              {t}
            </span>
          ))}
        </div>
        <div className={s.area}>
          {ticks.slice(1).map((t) => (
            <span key={t} className={s.gridLine} style={{ bottom: `${(t / scaleM) * 100}%` }} />
          ))}
          <div className={s.cols}>
            {items.map((it) => {
              const h = ROCKET_EXTENT[it.id].heightM;
              const active = it.id === activeId;
              return (
                <button
                  key={it.id}
                  type="button"
                  className={`${s.col} ${active ? s.colActive : ""}`}
                  onClick={() => onPick(it.id)}
                  aria-label={`Select ${it.name}`}
                  aria-pressed={active}
                >
                  {active && (
                    <span className={s.heightTag} style={{ bottom: `${(h / scaleM) * 100}%` }}>
                      {h.toFixed(h % 1 ? 1 : 0)} m
                    </span>
                  )}
                  <RocketIllustration id={it.id} padM={0} style={{ height: `${(h / scaleM) * 100}%` }} title={it.name} />
                </button>
              );
            })}
          </div>
        </div>
      </div>
      <div className={s.labels}>
        {items.map((it) => (
          <span key={it.id} className={`${s.label} ${it.id === activeId ? s.labelActive : ""}`}>
            {it.label}
          </span>
        ))}
      </div>
    </div>
  );
}
