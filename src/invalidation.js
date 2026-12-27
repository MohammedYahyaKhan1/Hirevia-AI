// Publish only after the HTTP operation has succeeded. Editors keep their
// inputs and display the original API error on validation or version conflicts.
export async function withInvalidation(send, path, method, target = window) {
  const result = await send();
  if (method && method !== "GET" &&
      /^(applications|jobs|interviews|offers|campus|email-updates|notifications\/[^/]+$)/.test(path) &&
      !["notifications/check","notifications/read-all"].includes(path))
    target.dispatchEvent(new CustomEvent("shortlane:change", { detail: path }));
  return result;
}
