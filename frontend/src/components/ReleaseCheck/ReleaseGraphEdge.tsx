import { memo } from "react";
import { BaseEdge, type Edge, type EdgeProps } from "@xyflow/react";
import { roundedPath, type EdgeRoute } from "./graphLayout";

export type ReleaseEdgeData = {
  route: EdgeRoute | null;
  /** Tooltip, e.g. "NotifyPkg (new ticket) uses DbAdapterPkg (pool): 3 findings (2 entity, 1 package)". */
  title: string;
  count: number;
  labelFill: string;
  labelBg: string;
} & Record<string, unknown>;
export type ReleaseFlowEdge = Edge<ReleaseEdgeData, "releaseEdge">;

/**
 * An edge along ELK's orthogonal route (around the boxes) with the count label where ELK placed it, so the two
 * edges of a package pair with edges both ways never share a path or a label place. Falls back to a straight line
 * between the handles when there is no route.
 */
export const ReleaseEdge = memo(function ReleaseEdge(props: EdgeProps<ReleaseFlowEdge>) {
  const { data, markerEnd, style, sourceX, sourceY, targetX, targetY } = props;
  const pts = data?.route?.points.length ? data.route.points : [{ x: sourceX, y: sourceY }, { x: targetX, y: targetY }];
  const label = data?.route?.label ?? { x: (pts[0].x + pts[pts.length - 1].x) / 2, y: (pts[0].y + pts[pts.length - 1].y) / 2 };
  return (
    <g data-testid="release-edge" data-label-x={label.x} data-label-y={label.y}>
      <title>{data?.title}</title>
      <BaseEdge
        path={roundedPath(pts)}
        markerEnd={markerEnd}
        style={style}
        label={data ? String(data.count) : undefined}
        labelX={label.x}
        labelY={label.y}
        labelStyle={{ fill: data?.labelFill, fontSize: 10, fontWeight: 600 }}
        labelShowBg
        labelBgStyle={{ fill: data?.labelBg }}
        labelBgPadding={[4, 2]}
        labelBgBorderRadius={3}
      />
    </g>
  );
});

export const releaseEdgeTypes = { releaseEdge: ReleaseEdge };
