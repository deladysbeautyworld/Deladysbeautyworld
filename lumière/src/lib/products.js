/**
 * POS API Product Service
 * Replaces Supabase implementation with direct POS API calls.
 */

import { supabase } from "../utils/supabase.js";
import { getProductReviewSummaries } from "./productReviews.js";

const configuredApiUrl = (
  import.meta.env.VITE_POS_API_URL || 'https://delady-beauty-api.vercel.app/api'
).replace(/\/+$/, '');
const API_URL = configuredApiUrl.replace(
  'https://delady-api-production.up.railway.app',
  'https://delady-beauty-api.vercel.app'
);
const API_ORIGIN = new URL(API_URL, 'http://localhost').origin;
const API_KEY = import.meta.env.VITE_POS_API_KEY;
const CATEGORY_CACHE_KEY = 'lumiere.pos-categories.v2';
const CATEGORY_CACHE_TTL = 24 * 60 * 60 * 1000;
let categoriesPromise;

async function apiFetch(endpoint, options = {}) {
  if (!API_KEY?.trim()) {
    throw new Error('VITE_POS_API_KEY is not configured for this build.');
  }

  const url = `${API_URL}${endpoint}`;
  const headers = {
    'Content-Type': 'application/json',
    'x-api-key': API_KEY.trim(),
    ...options.headers,
  };

  const response = await fetch(url, { ...options, headers });
  const contentType = response.headers.get('content-type') || '';
  const text = await response.text();
  let data;

  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    const responseType = contentType || 'an unknown content type';
    throw new Error(
      `POS API returned ${responseType} instead of JSON (HTTP ${response.status}). Check VITE_POS_API_URL and the deployed POS API configuration.`
    );
  }

  if (!response.ok) {
    throw new Error(
      data?.message || data?.error || `POS API error: ${response.status} ${response.statusText}`
    );
  }

  return data;
}

/**
 * Mappers to ensure the frontend receives the expected data shapes
 */

const SLUG_MAP = {}; // To be populated as we find mismatches

function normalizeImageUrl(imageSource) {
  if (!imageSource) return '';

  try {
    const sourceUrl = new URL(imageSource, API_ORIGIN);

    if (sourceUrl.hostname === 'delady-api-production.up.railway.app') {
      const imagePath = sourceUrl.pathname.replace(/^\/api(?=\/images\/)/, '');
      return `${API_ORIGIN}${imagePath}${sourceUrl.search}`;
    }

    if (/^\/(?:api\/)?images\//.test(sourceUrl.pathname)) {
      const imagePath = sourceUrl.pathname.replace(/^\/api(?=\/images\/)/, '');
      return `${API_ORIGIN}${imagePath}${sourceUrl.search}`;
    }

    if (sourceUrl.pathname.startsWith('/api/')) {
      return `${API_ORIGIN}${sourceUrl.pathname}${sourceUrl.search}`;
    }

    return sourceUrl.href;
  } catch {
    return String(imageSource);
  }
}

function createSlug(text) {
  return text
    .toLowerCase()
    .trim()
    .replace(/&/g, 'and')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '') || 'general';
}

function mapProduct(prod, { includeWholesale = false } = {}) {
  if (!prod) return null;
// ... (rest of the function)


  const imageSource = prod.image_url || prod.imageUrl;
  const imageUrl = normalizeImageUrl(imageSource);

  const reorderLevelValue = prod.ReOrderLevel ?? prod.reorder_level;
  const reorderLevel = reorderLevelValue === null || reorderLevelValue === undefined || reorderLevelValue === ''
    ? null
    : Number(reorderLevelValue);
  const onSaleValue = prod.OnSale ?? prod.is_on_sale ?? prod.on_sale;

  const categoryName = prod.Category || prod.category || 'General';
  const categorySlug = categoryName
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '') || 'general';
  const categoryId = prod.GroupID ?? prod.category_id ?? categoryName;

  return {
    id: prod.ProductID ?? prod.id,
    name: prod.ProductName || prod.name || 'Unnamed Product',
    description: prod.description || '',
    price: Number(prod.SellPrice ?? prod.price) || 0,
    image_url: imageUrl,
    image_url_source: imageSource || '',
    rating: Number(prod.average_rating) || 0,
    review_count: Number(prod.reviews_count) || 0,
    stock: Number(prod.QtyInStock ?? prod.stock_quantity ?? prod.stock) || 0,
    pack_size: prod.PackSize ?? prod.pack_size ?? null,
    is_on_sale: onSaleValue === true || ['1', 'true', 'yes'].includes(String(onSaleValue).toLowerCase()),
    reorder_level: Number.isFinite(reorderLevel) ? reorderLevel : null,
    expiry_date: prod.ExpireDate ?? prod.expiry_date ?? null,
    ...(includeWholesale && {
      wholesale_price: Number(prod.WholesalePrice ?? prod.wholesale_price) || 0,
    }),
    tags: Array.isArray(prod.tags) ? prod.tags : [],
    is_featured: !!prod.is_featured,
    created_at: prod.created_at,
    category_id: categoryId,
    categories: { id: categoryId, name: categoryName, slug: categorySlug },
    product_variants: (prod.variants || []).map(v => ({
      id: v.id,
      name: v.name || 'Standard',
      type: v.type || 'variant',
      price: Number(v.price) || Number(prod.price) || 0,
      stock: Number(v.stock) || 0,
      sku: v.sku || '',
    })),
  };
}

function normalizeInteger(value, fallback, min, max = Infinity) {
  const parsed = Number(value);
  if (!Number.isFinite(parsed)) return fallback;
  return Math.min(max, Math.max(min, Math.floor(parsed)));
}

async function attachReviewSummaries(products) {
  const summaries = await getProductReviewSummaries(products.map((product) => product.id));
  return products.map((product) => ({
    ...product,
    ...(summaries.get(String(product.id)) ?? {}),
  }));
}

/**
 * Fetch all categories
 */
export async function getCategories(onUpdate) {
  try {
    const cached = JSON.parse(window.localStorage.getItem(CATEGORY_CACHE_KEY));
    if (cached?.expiresAt > Date.now() && Array.isArray(cached.categories)) {
      onUpdate?.(cached.categories);
      return cached.categories;
    }
  } catch {
    // Ignore unavailable storage and refresh categories from the POS API.
  }

  if (!categoriesPromise) {
    categoriesPromise = (async () => {
      const data = await apiFetch('/categories');
      const categoryMap = new Map();
      data.groups?.forEach((group) => {
        categoryMap.set(group.slug, {
          id: group.slug,
          name: group.name,
          slug: group.slug,
        });
        group.subcategories?.forEach((subcategory) => {
          categoryMap.set(subcategory.slug, {
            id: subcategory.slug,
            name: subcategory.name,
            slug: subcategory.slug,
          });
        });
      });
      data.collections?.forEach((collection) => {
        categoryMap.set(collection.slug, {
          id: collection.slug,
          name: collection.name,
          slug: collection.slug,
        });
      });

      const categories = [...categoryMap.values()];
      onUpdate?.(categories);
      try {
        window.localStorage.setItem(CATEGORY_CACHE_KEY, JSON.stringify({
          expiresAt: Date.now() + CATEGORY_CACHE_TTL,
          categories,
        }));
      } catch {
        // Keep the in-memory result when browser storage is unavailable.
      }
      return categories;
    })().catch((error) => {
      categoriesPromise = null;
      throw error;
    });
  }

  const categories = await categoriesPromise;
  onUpdate?.(categories);
  return categories;
}

/**
 * Fetch products with optional filters
 */
export async function getProducts(options = {}) {
  const {
    category = null,
    tag = null,
    minPrice = null,
    maxPrice = null,
    sort = null,
    page = 0,
    pageSize = 9,
  } = options;

  let endpoint = '/products';
  const params = new URLSearchParams();

  if (category) {
    const slug = SLUG_MAP[category] || createSlug(category);
    if (slug && slug !== 'general') {
      endpoint = `/categories/${encodeURIComponent(slug)}/products`;
    }
  }

  if (tag) params.append('q', tag);
  const normalizedPage = normalizeInteger(page, 0, 0);
  const apiPage = normalizedPage + 1;
  const apiPageSize = normalizeInteger(pageSize, 9, 1, 100);
  params.append('page', apiPage);
  params.append('pageSize', apiPageSize);

  const queryStr = params.toString();
  const finalEndpoint = queryStr ? `${endpoint}?${queryStr}` : endpoint;

  const data = await apiFetch(finalEndpoint);
  const productsRaw = Array.isArray(data) ? data : (data.products || []);
  let products = productsRaw.map(mapProduct);

  if (minPrice !== null) {
    products = products.filter((product) => product.price >= Number(minPrice));
  }
  if (maxPrice !== null) {
    products = products.filter((product) => product.price <= Number(maxPrice));
  }
  if (sort === 'price_asc') {
    products.sort((a, b) => a.price - b.price);
  } else if (sort === 'price_desc') {
    products.sort((a, b) => b.price - a.price);
  } else if (sort === 'popular') {
    products.sort((a, b) => b.review_count - a.review_count);
  } else if (sort === 'rating') {
    products.sort((a, b) => b.rating - a.rating);
  }

  const total = data.total ?? products.length;
  products = await attachReviewSummaries(products);

  return {
    products,
    total: total,
    page: normalizedPage,
    pageSize: apiPageSize,
    totalPages: data.totalPages ?? Math.ceil(total / apiPageSize),
  };
}

export async function getProductPreview(tag) {
  const params = new URLSearchParams({
    q: tag,
    page: '1',
    pageSize: '1',
  });
  const data = await apiFetch(`/products?${params.toString()}`);
  const productsRaw = Array.isArray(data) ? data : (data.products || []);
  const total = Number(data.total ?? productsRaw.length);

  return {
    product: productsRaw.length ? mapProduct(productsRaw[0]) : null,
    total: Number.isFinite(total) ? total : productsRaw.length,
  };
}

/**
 * Paginated product list for the admin dashboard.
 */
export async function getAdminProducts({ search = "", page = 0, pageSize = 20 } = {}) {
  const normalizedPage = normalizeInteger(page, 0, 0);
  const normalizedPageSize = normalizeInteger(pageSize, 20, 1, 100);
  const params = new URLSearchParams({
    page: String(normalizedPage + 1),
    pageSize: String(normalizedPageSize),
  });
  if (search) params.set("q", search);

  const data = await apiFetch(`/products?${params.toString()}`);
  const productsRaw = Array.isArray(data) ? data : (data.products || []);
  const total = Number(data.total ?? productsRaw.length);

  return {
    products: productsRaw.map((product) => mapProduct(product, { includeWholesale: true })),
    total,
    page: normalizedPage,
    pageSize: normalizedPageSize,
    totalPages: Number(data.totalPages ?? Math.ceil(total / pageSize)),
  };
}

/**
 * Fetch a single product by ID
 */
export async function getProductById(id) {
  const prod = await apiFetch(`/products/${id}`);
  return mapProduct(prod);
}

/**
 * Fetch featured products for homepage
 */
export async function getFeaturedProducts(limit = 4) {
  const { products } = await getProducts({ pageSize: limit });
  return products;
}

/**
 * Related products — same category, excludes current product
 */
export async function getRelatedProducts(categoryId, excludeId, limit = 4) {
  let endpoint = '/products';
  const params = new URLSearchParams();

  if (categoryId) {
    const slug = SLUG_MAP[categoryId] || createSlug(categoryId);
    if (slug && slug !== 'general') {
      endpoint = `/categories/${encodeURIComponent(slug)}/products`;
    }
  }

  params.append('page', '1');
  params.append('pageSize', String(Math.min(100, limit + 1)));

  const queryStr = params.toString();
  const finalEndpoint = queryStr ? `${endpoint}?${queryStr}` : endpoint;

  const data = await apiFetch(finalEndpoint);
  const productsRaw = Array.isArray(data) ? data : (data.products || []);

  const relatedProducts = productsRaw
    .map(mapProduct)
    .filter(p => p.id !== excludeId)
    .slice(0, limit);
  return attachReviewSummaries(relatedProducts);
}

/**
 * Search products by name or description
 */
export async function searchProducts(searchQuery, limit = 6) {
  const params = new URLSearchParams({ q: searchQuery, page: '1', pageSize: String(limit) });
  const data = await apiFetch(`/products?${params.toString()}`);
  const productsRaw = Array.isArray(data) ? data : (data.products || []);
  return productsRaw.map(mapProduct);
}

/**
 * Get delivery fee for a specific Nigerian state
 * Note: Still using Supabase for delivery zones as they aren't in POS API
 */
export async function getDeliveryFee(state) {
  const { data, error } = await supabase
    .from("delivery_zones")
    .select("fee, zone_name")
    .contains("states", [state])
    .single();

  if (error) return null;
  return data;
}

export async function getDeliveryZones() {
  const { data, error } = await supabase
    .from("delivery_zones")
    .select("*")
    .order("fee", { ascending: true });

  if (error) throw error;
  return data || [];
}

/**
 * Inventory snapshot for the admin overview, built from the POS API.
 * The API has no stats endpoint, so this walks the product list in pages of
 * 100 (capped at `maxPages`) and aggregates client-side.
 */
export async function getInventorySnapshot({ maxPages = 10 } = {}) {
  const pageSize = 100;
  const first = await apiFetch(`/products?page=1&pageSize=${pageSize}`);
  const totalPages = Math.min(Number(first.totalPages ?? 1) || 1, maxPages);
  const rest = await Promise.all(
    Array.from({ length: Math.max(0, totalPages - 1) }, (_, index) =>
      apiFetch(`/products?page=${index + 2}&pageSize=${pageSize}`)
    )
  );

  const products = [first, ...rest]
    .flatMap((page) => (Array.isArray(page) ? page : page.products || []))
    .map((product) => mapProduct(product, { includeWholesale: true }));

  const total = Number(first.total ?? products.length);
  let inStock = 0;
  let outOfStock = 0;
  let stockValue = 0;
  const lowStock = [];

  for (const product of products) {
    const quantity = Number(product.stock) || 0;
    stockValue += quantity * (Number(product.price) || 0);
    if (quantity <= 0) {
      outOfStock += 1;
      continue;
    }
    inStock += 1;
    if (quantity <= (product.reorder_level ?? 5)) lowStock.push(product);
  }

  lowStock.sort((a, b) => a.stock - b.stock);

  return {
    total,
    scanned: products.length,
    inStock,
    outOfStock,
    lowStockCount: lowStock.length,
    lowStock: lowStock.slice(0, 6),
    stockValue,
  };
}

/** Lightweight reachability check for the POS API. */
export async function pingPosApi() {
  const started = performance.now();
  await apiFetch('/products?page=1&pageSize=1');
  return Math.round(performance.now() - started);
}
