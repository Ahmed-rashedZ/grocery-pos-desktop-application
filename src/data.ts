/// <reference types="vite/client" />
import {
  LayoutGrid,
  CupSoda,
  Milk,
  Croissant,
  Wheat,
  Candy,
  Apple,
} from "lucide-react";
export const SHOP = "codex";
// أرقام categories محفوظة مع كل منتج في القاعدة، فالقائمة السريعة خارجها حتى لا تتغير
export const QUICK = -1;
export const categories = [
  "الكل",
  "مشروبات",
  "ألبان",
  "مخبوزات",
  "مواد غذائية",
  "تسالي",
  "فواكه",
];
export const icons = [
  LayoutGrid,
  CupSoda,
  Milk,
  Croissant,
  Wheat,
  Candy,
  Apple,
];
export const pics = import.meta.glob("./items/*.webp", {
  eager: true,
  import: "default",
}) as Record<string, string>;
export type Product = {
  id: number;
  name: string;
  code: string;
  cat: number;
  price: number;
  cost: number;
  stock: number;
  pic: string;
  hidden?: boolean;
  quick?: boolean;
  box?: number;
};
export type Line = Product & { qty: number };
export type Sale = {
  id: number;
  date: string;
  user: string;
  items: Line[];
  total: number;
  discount: number;
  paid: number;
  method: string;
  voided?: boolean;
};
export type Store = {
  products: Product[];
  sales: Sale[];
  moves: {
    date: string;
    name: string;
    from: number;
    to: number;
    reason: string;
  }[];
  name: string;
  width: number;
  auto: boolean;
};
const rows: [number, string, number, number, number, number?][] = [
  [1, "حليب كامل الدسم 1 لتر", 2, 6.5, 32, 12],
  [0, "كوكاكولا 330 مل", 1, 3, 48, 24],
  [2, "خبز توست أبيض", 3, 4.5, 18],
  [3, "عصير برتقال 1 لتر", 1, 7, 24, 12],
  [5, "مياه معدنية 500 مل", 1, 1, 96, 12],
  [4, "شيبس ملح 150 جم", 5, 3.5, 36, 18],
  [7, "زيت دوار الشمس 1 لتر", 4, 10, 21, 12],
  [6, "أرز أبيض 1 كجم", 4, 8, 35],
  [8, "شوكولاتة بالبندق", 5, 14, 12],
  [9, "زبادي بالفواكه", 2, 2.5, 19],
  [11, "بيض طازج 6 حبات", 4, 5, 5],
  [14, "مكرونة سباغيتي", 4, 4, 25],
  [10, "لوح شوكولاتة", 5, 3, 42],
  [12, "مشروب ليمون", 1, 3, 32],
  [13, "معجون طماطم", 4, 4, 8],
  [15, "كرواسون", 3, 2, 15],
  [16, "سكر 1 كجم", 4, 5, 42],
  [17, "تفاح أخضر", 6, 2, 26],
];
const daily = ["خبز توست أبيض", "مياه معدنية 500 مل", "بيض طازج 6 حبات", "كرواسون"];
export const demo: Store = {
  name: SHOP,
  width: 80,
  auto: false,
  sales: [],
  moves: [],
  products: rows.map(([pic, name, cat, price, stock, box], i) => ({
    id: i + 1,
    name,
    code: String(10001 + i),
    cat,
    price,
    stock,
    cost: Math.round(price * 80) / 100,
    pic: String(pic),
    quick: daily.includes(name),
    box,
  })),
};
export const round = (v: number) => Math.round(v * 100) / 100;
export const money = (v: number) => v.toFixed(2) + " د.ل";
// صيغة المعدود: 1 قطعة، 5 قطع، 12 قطعة / 1 صندوق، 5 صناديق، 12 صندوق
export const unitName = (n: number, box = false) => {
  const few = n % 100 > 2 && n % 100 < 11;
  return box ? (few ? "صناديق" : "صندوق") : few ? "قطع" : "قطعة";
};
export const dateText = (s: string) =>
  new Date(s).toLocaleString("en-GB", {
    dateStyle: "short",
    timeStyle: "short",
  });
export const invoice = (n: number) => "#" + String(n).padStart(5, "0");
export const desktop = Boolean((window as any).__ZAD_DESKTOP__);
export const api = () => (window as any).pywebview.api;
export const initial = (): Store => {
  const saved = JSON.parse(localStorage.getItem("zad-store") || "null");
  // الاسم الافتراضي السابق فقط يُستبدل، أما الاسم الذي كتبه المستخدم فيبقى
  if (saved?.name === "متجر زاد") saved.name = SHOP;
  return saved || demo;
};
