
import { getAccounts } from "../finance";
import { requireTenantUserId } from "../user-session";
import type { AssistantResponse } from "../types";
import { chatWithFallback, getAiProviderConfig } from "./providers";
import { parseActionReply } from "./actions";

export async function analyzeReceiptImage(imageDataUrl: string, userId: number): Promise<AssistantResponse> {
  userId = requireTenantUserId(userId);
  const config = await getAiProviderConfig(userId);
  if (!config.apiKey) {
    throw new Error("الموديل غير مهيأ — حط API key من الإعدادات الأول");
  }

  const accounts = await getAccounts(userId);
  const prompt =
    `أنت محلل فواتير مصري. اقرأ الفاتورة/الإيصال في الصورة واستخرج عملية الشراء الرئيسية الواحدة.\n` +
    `رجع JSON بس بالشكل ده:\n` +
    `ACTION_JSON:{"type":"expense","amountEgp":رقم,"description":"وصف قصير بالعربي","category":"التصنيف"}\n` +
    `التصنيف من: طعام ومشروبات / مواصلات وبنزين / فواتير والتزامات / صحة وعلاج / سجائر / تسوق ومشتريات / أخرى.\n` +
    `لو مش قادر تقرا الصورة رجع: ACTION_JSON:{"error":"..."}`;

  const buildMessages = () => [
    {
      role: "user" as const,
      content: [
        { type: "text", text: prompt },
        { type: "image_url", image_url: { url: imageDataUrl } },
      ],
    },
  ];

  // Free routers can be flaky — retry the whole chain once if the model didn't
  // return an ACTION_JSON
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const { content } = await chatWithFallback({
        userId,
        messages: buildMessages(),
        maxTokens: 800,
        temperature: 0.1,
      });
      const parsed = parseActionReply(content, accounts, "قريت الفاتورة، جاهز أسجلها:");
      if (parsed.action || attempt === 1) return parsed;
    } catch (error) {
      if (attempt === 1) throw error;
    }
  }
  return { text: "قرأت الفاتورة لكن الموديل رجع شكل تاني — جرب تاني أو ارفع صورة أوضح." };
}

// ------------------------------------------------------------------
// FEATURE: Bank / InstaPay / Vodafone notification → ParsedAction
// ------------------------------------------------------------------
