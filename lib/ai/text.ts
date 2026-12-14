// Pure Arabic text helpers (no I/O).

export function normalizeArabic(text: string): string {
  return text
    .replace(/[\u064B-\u0652]/g, "") // tashkeel
    .replace(/[أإآ]/g, "ا")
    .replace(/ؤ/g, "و")
    .replace(/ئ/g, "ي")
    .replace(/ى/g, "ي");
}

// Convert Eastern Arabic numerals (٠-٩) and common Arabic number words to standard number
export function parseArabicNumber(text: string): number | null {
  if (!text) return null;

  // Replace eastern arabic numerals
  const easternDigits = ["٠", "١", "٢", "٣", "٤", "٥", "٦", "٧", "٨", "٩"];
  let cleaned = text;
  easternDigits.forEach((digit, index) => {
    cleaned = cleaned.replaceAll(digit, index.toString());
  });

  // Check for common Arabic words
  const wordMap: Record<string, number> = {
    "ألفين": 2000,
    "الفين": 2000,
    "ألف": 1000,
    "الف": 1000,
    "خمسمية": 500,
    "خمسمائة": 500,
    "أربعمية": 400,
    "اربعمية": 400,
    "تلتمية": 300,
    "ثلاثمائة": 300,
    "ميتين": 200,
    "مائتين": 200,
    "مية": 100,
    "مائة": 100,
    "تسعين": 90,
    "تمانين": 80,
    "ثمانين": 80,
    "سبعين": 70,
    "ستين": 60,
    "خمسين": 50,
    "أربعين": 40,
    "اربعين": 40,
    "تلاتين": 30,
    "ثلاثين": 30,
    "عشرين": 20,
    "عشرة": 10,
    "خمسة": 5,
  };

  for (const [word, val] of Object.entries(wordMap)) {
    if (cleaned.includes(word)) {
      // If there's no digit matched, use this
      const digitMatch = cleaned.match(/\d+(\.\d+)?/);
      if (!digitMatch) return val;
    }
  }

  const match = cleaned.match(/\d+(\.\d+)?/);
  if (match) {
    return parseFloat(match[0]);
  }

  return null;
}

// ParsedAction & AssistantResponse come from ./types (re-exported above)

// ------------------------------------------------------------------
// Financial Intelligence: "المتاح بعد الالتزامات" + "أثر أي قرار"
// ------------------------------------------------------------------
