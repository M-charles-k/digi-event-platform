/* The event categories, in the order they are shown, with the icon for each. The names match backend/src/categories.js
   (the API always reports the current name, so events saved under an older name show up under the new one). */

export const CATEGORIES = [
  ["Music", "music"],
  ["Sports & Outdoors", "mountain"],
  ["Business & Networking", "briefcase"],
  ["Workshops & Education", "book-open"],
  ["Food & Lifestyle", "utensils"],
  ["Arts & Culture", "brush"],
  ["Community", "users"],
  ["Nightlife", "moon"],
  ["Other", "sparkle"],
];

export const categoryIcon = (name) => CATEGORIES.find(([n]) => n === name)?.[1] ?? "sparkle";
export const categoryOrder = (name) => {
  const i = CATEGORIES.findIndex(([n]) => n === name);
  return i === -1 ? CATEGORIES.length : i;
};
