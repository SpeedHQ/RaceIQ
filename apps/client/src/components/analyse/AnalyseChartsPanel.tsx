import { getGame } from "@raceiq/shared/games/registry"
import { resolveAnalysisTelemetry } from "@raceiq/shared/racing/analysis/telemetry-capabilities"
import type { GameId } from "@raceiq/shared/games/ids";
import { forwardRef, memo, useCallback, useImperativeHandle, useMemo, useRef } from "react";
import { WHEEL_COLOR_VARS } from "@raceiq/scene-3d/colors";
import type { SemanticAnalysisFrame } from "@raceiq/scene-3d/semantic-frame";
import { m } from "@raceiq/client-platform/messages";
import { TelemetryChart } from "./AnalyseTelemetryChart";
import { useUnits } from "@raceiq/client-platform/hooks/useUnits";
import { buildChartData } from "./chart-data";


export interface ChartsPanelHandle {
  timeFracs: number[] | null;
  times: number[] | null;
  updateCursor: (idx: number) => void;
}

interface ChartsPanelProps {
  gameId: GameId;
  semanticFrames: SemanticAnalysisFrame[];
  totalPackets: number;
  visualTimeFrac: number | null;
  onVisualFracChange: (frac: number | null) => void;
  onClickIndex: (idx: number) => void;
  onScrubStart: () => void;
  speedLabel: string;
}


export const AnalyseChartsPanel = memo(
  forwardRef<ChartsPanelHandle, ChartsPanelProps>(function AnalyseChartsPanel(
    { semanticFrames, totalPackets, visualTimeFrac, onVisualFracChange, onClickIndex, onScrubStart, speedLabel, gameId },
    ref,
  ) {
    const units = useUnits(gameId);
    const temperatureMetric = resolveAnalysisTelemetry(getGame(gameId)).tireTemperature;
    const isIRacing = gameId === "iracing";
    const tireTemperatureSemanticId = temperatureMetric.source !== "unavailable" && temperatureMetric.binding?.kind === "value"
      ? temperatureMetric.binding.semanticId
      : "tire.temperature.surface.representative";
    const chartData = useMemo(
      () => buildChartData(semanticFrames, tireTemperatureSemanticId, units.temp),
      [semanticFrames, tireTemperatureSemanticId, units.temp],
    );
    const scrollRef = useRef<HTMLDivElement>(null);
    const cursorLineRef = useRef<HTMLDivElement>(null);
    const chartDataRef = useRef(chartData);
    chartDataRef.current = chartData;

    // Move shared cursor with a DOM style update; canvas resize/redraw per frame
    // made chart scrubbing wait behind a full overlay repaint.
    const drawSharedCursor = useCallback(
      (idx: number) => {
        const line = cursorLineRef.current;
        const scroll = scrollRef.current;
        if (!line || !scroll) return;

        const w = scroll.clientWidth;
        const totalPackets = semanticFrames.length;
        const timeFracs = chartDataRef.current?.timeFracs;
        if (w <= 0 || totalPackets < 2) {
          line.style.display = "none";
          return;
        }

        const lowerIndex = Math.max(0, Math.min(semanticFrames.length - 1, Math.floor(idx)));
        const upperIndex = Math.min(semanticFrames.length - 1, lowerIndex + 1);
        const fraction = Math.max(0, Math.min(1, idx - lowerIndex));
        const firstFrac = timeFracs?.[lowerIndex];
        const nextFrac = timeFracs?.[upperIndex];
        const xFrac = firstFrac != null && nextFrac != null
          ? firstFrac + (nextFrac - firstFrac) * fraction
          : idx / (totalPackets - 1);
        const leftPad = 12 + 40;
        const rightPad = 12 + 8;
        const chartW = w - leftPad - rightPad;
        const cx = Math.max(leftPad + 2, leftPad + xFrac * chartW);
        line.style.display = "";
        line.style.height = `${scroll.scrollHeight}px`;
        line.style.left = `${Math.round(cx)}px`;
      },
      [semanticFrames.length],
    );

    useImperativeHandle(
      ref,
      () => ({
        get timeFracs() {
          return chartDataRef.current?.timeFracs ?? null;
        },
        get times() {
          return chartDataRef.current?.times ?? null;
        },
        updateCursor: drawSharedCursor,
      }),
      [drawSharedCursor],
    );

    if (!chartData) return null;
    const usableSeries = (semanticId: string, series: number[]) => isIRacing
      ? series.map((value, index) => {
          const frame = semanticFrames[index];
          const state = frame?.states[semanticId];
          const freshness = frame?.freshness[semanticId];
          return (state === undefined || state === "ok") && (freshness === undefined || freshness === "fresh") ? value : NaN;
        })
      : series;
    const speed = usableSeries("motion.speed", chartData.speed);
    const throttle = usableSeries("inputs.accel", chartData.throttle);
    const brake = usableSeries("inputs.brake", chartData.brake);
    const clutch = usableSeries("inputs.clutch", chartData.clutch);
    const rpm = usableSeries("engine.current-engine-rpm", chartData.rpm);
    const steering = usableSeries("inputs.steer", chartData.steering);
    const hasData = (series: number[]) => series.some(Number.isFinite);
    const common = {
      totalPackets,
      timeFracs: chartData.timeFracs,
      visualTimeFrac,
      onVisualFracChange,
      onClickIndex,
      onScrubStart,
    };

    return (
      <div className="relative flex-none overflow-visible @5xl/workspace:min-h-0 @5xl/workspace:flex-1 @5xl/workspace:overflow-y-auto" ref={scrollRef}>
        <div ref={cursorLineRef} className="pointer-events-none absolute top-0 bottom-0 z-10 border-l border-dotted border-app-text/50" style={{ display: "none" }} aria-hidden="true" />
        <div className="p-3 space-y-2">
          {(!isIRacing || hasData(speed)) && <TelemetryChart series={[{ data: speed, color: "var(--telemetry-speed)", label: `${m.label_speed()} (${speedLabel})` }]} {...common} height={100} />}
          {(!isIRacing || hasData(throttle) || hasData(brake) || hasData(clutch)) && <TelemetryChart
            series={isIRacing
              ? [
                  ...(hasData(throttle) ? [{ data: throttle, color: "var(--ch-throttle)", label: m.analyse_chart_throttle() }] : []),
                  ...(hasData(brake) ? [{ data: brake, color: "var(--ch-brake)", label: m.analyse_chart_brake() }] : []),
                  ...(hasData(clutch) ? [{ data: clutch, color: "var(--app-accent)", label: m.streaming_clutch() }] : []),
                ]
              : [
                  { data: chartData.throttle, color: "var(--ch-throttle)", label: m.analyse_chart_throttle() },
                  { data: chartData.brake, color: "var(--ch-brake)", label: m.analyse_chart_brake() },
                ]}
            {...common}
            height={100}
          />}
          {(!isIRacing || hasData(rpm)) && <TelemetryChart series={[{ data: rpm, color: "var(--telemetry-rpm)", label: m.dataguide_rpm() }]} {...common} height={100} />}
          {(!isIRacing || hasData(steering)) && <TelemetryChart series={[{ data: steering, color: "var(--telemetry-steering)", label: m.analyse_chart_steering() }]} {...common} height={80} />}
          {chartData.wheelRotationFL && chartData.wheelRotationFR && chartData.wheelRotationRL && chartData.wheelRotationRR && (
            <TelemetryChart
              series={[
                { data: chartData.wheelRotationFL, color: WHEEL_COLOR_VARS[0], label: `${m.analyse_chart_wheel_rotation()} FL (rad/s)` },
                { data: chartData.wheelRotationFR, color: WHEEL_COLOR_VARS[1], label: `${m.analyse_chart_wheel_rotation()} FR (rad/s)` },
                { data: chartData.wheelRotationRL, color: WHEEL_COLOR_VARS[2], label: `${m.analyse_chart_wheel_rotation()} RL (rad/s)` },
                { data: chartData.wheelRotationRR, color: WHEEL_COLOR_VARS[3], label: `${m.analyse_chart_wheel_rotation()} RR (rad/s)` },
              ]}
              {...common}
              height={80}
            />
          )}
          {chartData.drs && <TelemetryChart series={[{ data: chartData.drs, color: "var(--telemetry-drs)", label: m.analyse_chart_drs() }]} {...common} height={40} />}
          {chartData.ersStore && chartData.ersDeployed && (
            <TelemetryChart
              series={[
                { data: chartData.ersStore, color: "var(--telemetry-ers-store)", label: m.analyse_chart_ers_store() },
                { data: chartData.ersDeployed, color: "var(--telemetry-ers-deployed)", label: m.analyse_chart_ers_deployed() },
              ]}
              {...common}
              height={80}
            />
          )}
          {!isIRacing && <TelemetryChart
            series={[
              { data: chartData.tireTempFL, color: WHEEL_COLOR_VARS[0], label: `${chartData.tireCoreTempFL || chartData.tireCarcassTempFL ? m.analyse_chart_surface_temp() : m.analyse_chart_tire_temp()} FL ${units.tempLabel}` },
              { data: chartData.tireTempFR, color: WHEEL_COLOR_VARS[1], label: `${chartData.tireCoreTempFR || chartData.tireCarcassTempFR ? m.analyse_chart_surface_temp() : m.analyse_chart_tire_temp()} FR ${units.tempLabel}` },
              { data: chartData.tireTempRL, color: WHEEL_COLOR_VARS[2], label: `${chartData.tireCoreTempRL || chartData.tireCarcassTempRL ? m.analyse_chart_surface_temp() : m.analyse_chart_tire_temp()} RL ${units.tempLabel}` },
              { data: chartData.tireTempRR, color: WHEEL_COLOR_VARS[3], label: `${chartData.tireCoreTempRR || chartData.tireCarcassTempRR ? m.analyse_chart_surface_temp() : m.analyse_chart_tire_temp()} RR ${units.tempLabel}` },
            ]}
            {...common}
            height={80}
          />}
          {!isIRacing && chartData.tireCoreTempFL && chartData.tireCoreTempFR && chartData.tireCoreTempRL && chartData.tireCoreTempRR && (
            <TelemetryChart
              series={[
                { data: chartData.tireCoreTempFL, color: WHEEL_COLOR_VARS[0], label: `${m.label_core()} FL ${units.tempLabel}` },
                { data: chartData.tireCoreTempFR, color: WHEEL_COLOR_VARS[1], label: `${m.label_core()} FR ${units.tempLabel}` },
                { data: chartData.tireCoreTempRL, color: WHEEL_COLOR_VARS[2], label: `${m.label_core()} RL ${units.tempLabel}` },
                { data: chartData.tireCoreTempRR, color: WHEEL_COLOR_VARS[3], label: `${m.label_core()} RR ${units.tempLabel}` },
              ]}
              {...common}
              height={80}
            />
          )}
          {!isIRacing && chartData.tireCarcassTempFL && chartData.tireCarcassTempFR && chartData.tireCarcassTempRL && chartData.tireCarcassTempRR && (
            <TelemetryChart
              series={[
                { data: chartData.tireCarcassTempFL, color: WHEEL_COLOR_VARS[0], label: `${m.label_carcass()} FL ${units.tempLabel}` },
                { data: chartData.tireCarcassTempFR, color: WHEEL_COLOR_VARS[1], label: `${m.label_carcass()} FR ${units.tempLabel}` },
                { data: chartData.tireCarcassTempRL, color: WHEEL_COLOR_VARS[2], label: `${m.label_carcass()} RL ${units.tempLabel}` },
                { data: chartData.tireCarcassTempRR, color: WHEEL_COLOR_VARS[3], label: `${m.label_carcass()} RR ${units.tempLabel}` },
              ]}
              {...common}
              height={80}
            />
          )}
          {chartData.brakeTempFL && chartData.brakeTempFR && chartData.brakeTempRL && chartData.brakeTempRR && (
            <TelemetryChart
              series={[
                { data: chartData.brakeTempFL, color: WHEEL_COLOR_VARS[0], label: `${m.analyse_wheels_brake()} FL ${units.tempLabel}` },
                { data: chartData.brakeTempFR, color: WHEEL_COLOR_VARS[1], label: `${m.analyse_wheels_brake()} FR ${units.tempLabel}` },
                { data: chartData.brakeTempRL, color: WHEEL_COLOR_VARS[2], label: `${m.analyse_wheels_brake()} RL ${units.tempLabel}` },
                { data: chartData.brakeTempRR, color: WHEEL_COLOR_VARS[3], label: `${m.analyse_wheels_brake()} RR ${units.tempLabel}` },
              ]}
              {...common}
              height={80}
            />
          )}
        </div>
      </div>
    );
  }),
);
