export type {
  AuditBucket,
  CutEndAngle,
  CutLine,
  DraftBomLine,
  InstantiatedPlan,
  LengthConvention,
  ParsedComponentName,
  ProfileCode,
  WalkerExport,
  WalkerStick,
} from "./types";

export {
  formatDrawingPartNumber,
  looksLikeCutListName,
  parseComponentName,
  profileToRmSku,
  resolveProfile,
} from "./parse-component-name";

export {
  DEFAULT_TUBE_SCRAP_FACTOR,
  classifyLengthConvention,
  formatCutNote,
  inchesToFeet,
  longPointFromShort,
  mitreOffsetIn,
  shortPointFromLong,
} from "./long-point";

export {
  BRAVADA_CLUB_CHAIR_FIN,
  BRAVADA_SHARED_ARM_SKU,
  WATERFALL_DINING_TABLE_FIN,
  bravadaClubChairFixtureWalker,
  instantiateBravadaClubChair,
  instantiateWaterfallDiningTable,
} from "./family-templates";

export { critiqueCutlistPlan } from "./vision-critic";

export {
  buildBoxTriangles,
  classifyExtrusion,
  classifyPart,
  eigenSym3,
  evaluateCadDimensionGate,
  measureByFaceNormals,
  parseDaeWeldment,
  parseDaeWeldmentFromXml,
  rollupTubes,
  transformPointRowMajor,
  type CadDimensionGate,
  type InstanceHit,
  type ParseDaeResult,
  type PartClass,
  type TubeRollup,
} from "./parse-dae-weldment";

export {
  CUT_LIST_TRAILER_RE,
  coerceCutLine,
  coerceCutListColumn,
  composeBomNotes,
  endsLabel,
  formatFloorCutCard,
  formatKatanaIngredientNote,
  noteLooksLikeLegacyCutList,
  parseFreeTextCutCards,
  resolveDraftCutsAndNote,
  resolveKatanaIngredientNotes,
  splitBomNotes,
  type BomNotesParts,
} from "./notes-codec";
