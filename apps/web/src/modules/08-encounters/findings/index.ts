// apps/web/src/modules/08-encounters/findings — the visit findings UI the note composer mounts (WF09): ADLs, nutrition, weight and height.

export type { AdlPanelProps } from "./adl-panel";
export { AdlPanel } from "./adl-panel";
export type { BodyMeasureFieldsProps } from "./body-measure-fields";
export { BodyMeasureFields, useWeightHistory } from "./body-measure-fields";
export type { WeightHistoryView, WeightReading } from "./findings-api";
export type { BodyMeasureValues, HeightUnit, WeightUnit } from "./findings-model";
export {
  EMPTY_BODY_MEASURES,
  bodyMeasureErrors,
  bodyMeasurePayload,
  computeBmi,
} from "./findings-model";
export type { NutritionPanelProps } from "./nutrition-panel";
export { NutritionPanel } from "./nutrition-panel";
