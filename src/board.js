import { stages, validate } from "../fields.js";

export async function loadBoard(request, path, active = () => true) {
  const params = new URLSearchParams(path.split("?")[1]);
  params.set("limit", "100");
  const items = new Map();
  let first;
  for (let page = 1; active(); page++) {
    params.set("page", String(page));
    const result = await request("applications?" + params);
    first ??= result;
    for (const item of result.items) items.set(item._id, item);
    if (!result.items.length || page * result.limit >= first.total) break;
  }
  return { ...first, items: [...items.values()] };
}

export function updateApplication(request, item, value, key = crypto.randomUUID()) {
  return request("PUT", item._id, { ...value, version: item.version }, key);
}

export async function moveCard(request, item, stage, preview) {
  if (!item || !stages.includes(stage) || item.stage === stage) return null;
  const { value, error } = validate({ ...item, stage, closedReason: "" });
  if (error) throw Error(error);
  preview({ ...item, ...value });
  try {
    return await updateApplication(request, item, value);
  } catch (error) {
    preview(item);
    throw error;
  }
}
