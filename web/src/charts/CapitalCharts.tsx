import { priceDecimals } from '../securities/security-catalog'
import { seriesUrl } from "../market/intraday";
import { useJson } from "../use-json";
import { useState } from "react";
import { etfTime, formatEtfLots, ratioLabel, type EtfHit, type EtfOverlay } from "../etf/etf";
import { turnoverChangePercent, type TurnoverComparison } from "../market/turnover";
import type { EtfSeries, FlowPoint } from "../contract";
import { formatAmount as formatSignedAmount, formatDelta } from "../presentation";
import { formatAmount, minuteOfDay, tradingMinute } from "./geometry";
import { SeriesPlot, type Series } from "./SeriesPlot";

const turnoverSeries: readonly Series<TurnoverComparison>[] = [
  { label: "当日", color: "accent", value: (point) => point.today },
  { label: "上一交易日", color: "muted", dashed: true, value: (point) => point.previous },
];

const changeSeries: readonly Series<TurnoverComparison>[] = [
  { label: "较上日同刻增减幅", color: "accent", showExtrema: true, value: turnoverChangePercent },
];

function turnoverChangeAmount({ today, previous }: TurnoverComparison) {
  return today === null || previous === null ? null : today - previous;
}

function EtfDetail({ hits }: { hits: EtfHit[] }) {
  const [symbol, select] = useState("");
  const selected = hits.find(hit => hit.target.symbol === symbol) ?? hits[0]!;
  const { episode, point } = selected;
  return <div className="etf-detail">
    <strong>ETF 放量 · {hits.length} 只</strong>
    <div className="etf-list">
      {hits.map(hit => <button key={hit.target.symbol} type="button" tabIndex={-1}
        aria-pressed={hit === selected} onClick={() => select(hit.target.symbol)}>
        <span>{hit.target.name}</span>
        <span className="decimal">{hit.point.minutes} 分钟 {formatAmount(hit.point.amount)} · {ratioLabel(hit.point)}</span>
      </button>)}
    </div>
    <div>{selected.target.symbol.slice(2)}&emsp;{episode.start.time}–{episode.end.time}&emsp;单分钟最低 {formatAmount(point.minimum)}</div>
    <EtfMinutes key={selected.date + selected.target.symbol + selected.latest} selected={selected} />
  </div>;
}

function EtfMinutes({ selected }: { selected: EtfHit }) {
  const { date, target, point, review, until, latest } = selected;
  const { data: rows } = useJson<Record<string, EtfSeries>>(seriesUrl(date, [target.symbol], [], review));
  if (rows === undefined) return <div>加载分时…</div>;
  const data = rows?.[target.symbol];
  if (!data || data.kind !== "etf") return <div>分时暂不可用</div>;
  const minutes = data.points.filter(bar => bar.index <= latest && (!until || etfTime(bar.index) <= until))
    .map(bar => ({ ...bar, time: etfTime(bar.index) }));
  const bar = minutes.find(bar => bar.index === point.index);
  if (!bar) return <div>分时暂不可用</div>;
  return <>
    <div className="decimal">{point.time}&emsp;{bar.price.toFixed(priceDecimals('etf'))} 元&emsp;{formatEtfLots(bar.volume_lots)}</div>
    <div inert>
      <SeriesPlot preset="spark" label={selected.target.name + "分时"} points={minutes} session="mainland"
        format={value => value.toFixed(priceDecimals('etf'))}
        bands={[{ start: point.index + .5, end: point.index + 1.5, count: 5 }]}
        series={[{ label: "价格", color: "accent", value: item => item.price }]}
        bottomBars={{ label: "成交额", value: item => item.amount,
          color: (item, i) => item.price >= (minutes[i - 1]?.price ?? item.price) ? "up" : "down" }} />
    </div>
  </>;
}

export function TurnoverChart({ points, etfs }: { points: readonly TurnoverComparison[]; etfs?: EtfOverlay }) {
  const [showAmounts, setShowAmounts] = useState(false);
  const comparable = points.some((point) => turnoverChangePercent(point) !== null);
  const percent = comparable && !showAmounts;
  return (
    <SeriesPlot
      preset="full"
      label={percent ? "累计成交额较上日同刻增减幅，双击或按空格切换至金额" :
        comparable ? "累计成交额，双击或按空格切换至增减幅" : "累计成交额"}
      onToggle={comparable ? () => setShowAmounts((current) => !current) : undefined}
      points={points}
      initialIndex={Math.max(0, points.findLastIndex(point => point.today != null))}
      bands={etfs?.bands}
      tipContent={point => {
        const hits = etfs?.hits.get(point.time);
        return hits && <EtfDetail hits={hits} />;
      }}
      session="mainland"
      reference={0}
      baselineBars={turnoverChangeAmount}
      format={percent ? (value) => value === 0 ? "0%" : formatDelta(value, "%") : formatAmount}
      series={percent ? changeSeries : turnoverSeries}
      detail={(point) => {
        if (point.today === null) return [];
        const change = turnoverChangeAmount(point);
        return [
          ...(percent ? turnoverSeries.map(({ label, value }) => {
            const amount = value(point);
            return { name: label, value: amount === null ? "—" : formatAmount(amount) };
          }) : []),
          { name: "单分钟", value: point.minute === null ? "—" : formatAmount(point.minute) },
          { name: "较前一分钟", value: point.minute_change === null ? "—"
            : `${point.minute_change > 0 ? "+" : ""}${formatAmount(point.minute_change)}` },
          { name: "较上日同刻差额", value: change === null ? "—"
            : `${change > 0 ? "+" : ""}${formatAmount(change)}` },
        ];
      }}
    />
  );
}

type FundingPoint = FlowPoint & { minuteChange: number | null };

const fundingSeries: readonly Series<FundingPoint>[] = [
  { label: "主力净流入", color: "accent", showExtrema: true, value: (point) => point.main_net },
  { label: "超大单净流入", color: "up", behind: true, width: 0.8, value: (point) => point.super_large_net },
  { label: "大单净流入", color: "amber", behind: true, width: 0.8, value: (point) => point.large_net },
  { label: "中单净流入", color: "violet", behind: true, width: 0.8, value: (point) => point.medium_net },
  { label: "小单净流入", color: "down", behind: true, width: 0.8, value: (point) => point.small_net },
];

const formatFlow = (value: number) =>
  `${formatSignedAmount(value, true)}${Math.abs(value) < 1e4 ? "元" : ""}`;

export function FundingChart({ points }: { points: readonly FlowPoint[] }) {
  const [showOrders, setShowOrders] = useState(false);
  const fundingPoints = points.map((point, index): FundingPoint => {
    const previous = points[index - 1];
    if (!previous) {
      return { ...point, minuteChange: null };
    }

    const minutesApart = tradingMinute(minuteOfDay(point.time)) - tradingMinute(minuteOfDay(previous.time));
    return {
      ...point,
      minuteChange: minutesApart === 1 ? point.main_net - previous.main_net : null,
    };
  });

  return (
    <SeriesPlot
      preset="full"
      label={`大盘资金净流入分时，双击或按空格${showOrders ? "隐藏" : "显示"}各档订单净流入曲线`}
      onToggle={() => setShowOrders((current) => !current)}
      points={fundingPoints}
      session="mainland"
      reference={0}
      format={formatFlow}
      series={showOrders ? fundingSeries : fundingSeries.slice(0, 1)}
      tipSeries={fundingSeries}
      baselineBars={(point) => point.minuteChange}
      detail={(point) => [{
        name: "主力较前一分钟",
        value: point.minuteChange === null ? "—" : formatFlow(point.minuteChange),
      }]}
    />
  );
}
