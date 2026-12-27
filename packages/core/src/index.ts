// The file rules of spec/, once, for the server, the importer and the clients.
// zip.ts and manifest.ts need Node for inflate and SHA-256. A page imports the
// other files by name.
export { steps } from "./lines";
export { LIMITS, type Limit } from "./limits";
export { Refused } from "./refused";
export { byBytes, checkSet, decodeUtf8, editFiles, HIDDEN, isJunk, pathKey, pathRule, setProblems, type FileContent, type PathProblem } from "./paths";
export { AGENTS, matches, mayInstall, proposePlace, whatOf, type Agent, type Place, type What } from "./install";
export { holdsSecret, reviewOf, type Facts, type Finding, type ItemState, type Review } from "./findings";
export { asText, checkKind, frontmatter, headOf, kindRule, type Kind } from "./kinds";
export { manifestOf, manifestText, readManifest, type FileEntry, type Manifest } from "./manifest";
export { openZip, readZip, writeZip, ZipWriter, type ZipEntry } from "./zip";
