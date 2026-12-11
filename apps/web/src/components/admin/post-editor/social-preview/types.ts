import type { DistributionLinkMode, DistributionMediaPreview, DistributionProviderId, ThreadsPartPreview, XThreadSplit } from "@blog/shared";

/** Barcha preview kartalar uchun umumiy kirish: matn mahalliy (har tugma bosilishida), qolgani serverdan. */
export interface SocialPreviewModel {
  provider: DistributionProviderId;
  /** Hozirgi (tahrirlanayotgan) matn — to'g'ridan-to'g'ri textarea holatidan. */
  text: string;
  /** Platforma chegarasi (`null` — chegara yo'q). */
  limit: number | null;
  authorName: string;
  authorHandle: string | null;
  postUrl: string;
  postTitle: string;
  /** Serverda tanlangan rasm (yo'q yoki xato bo'lsa `null`). */
  imageUrl: string | null;
  linkMode: DistributionLinkMode | null;
  /** Instagram va Threads: karusel / video ma'lumotlari (serverdagi preview `media`). Yo'q yoki `none|image` bo'lsa — bitta rasm (`imageUrl`). */
  media?: DistributionMediaPreview | null;
  /** X zanjiri: `splitXThread` natijasi (API yuboradigan bo'laklarning aynan o'zi). Bor bo'lsa X kartasi tvitlar zanjirini chizadi. Threads'da: `splitThreadsChain` natijasi (faqat hisoblagich/ogohlantirish uchun; kartani `threadsParts` chizadi). */
  thread?: XThreadSplit | null;
  /** Faqat Threads: yuboriladigan postlar (`threadsPublishParts`: zanjir bo'laklari + javobdagi havola) yoki serverdagi `threadsParts`. Bo'sh/yo'q — bitta post. */
  threadsParts?: ThreadsPartPreview[] | null;
  /** Faqat Threads: "Mavzu tegi" (`topic_tag`); yo'q/`null` — tegsiz. */
  topicTag?: string | null;
  /** Faqat X: havola `reply` joyida bo'lsa — oxirgi javob tvitining matni (`xPublishParts`); yo'q/`null` — javob tviti yo'q. */
  xLinkReply?: string | null;
}
