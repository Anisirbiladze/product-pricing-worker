import express from "express";
import fetch from "node-fetch";
import { createClient } from "@supabase/supabase-js";

const app = express();
app.use(express.json());

const SUPABASE_URL = process.env.SUPABASE_URL;
const SUPABASE_SERVICE_ROLE_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY;
const SERPAPI_API_KEY = process.env.SERPAPI_API_KEY;

if (!SUPABASE_URL || !SUPABASE_SERVICE_ROLE_KEY || !SERPAPI_API_KEY) {
  console.error(
    "Missing env vars: SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, SERPAPI_API_KEY"
  );
  process.exit(1);
}

const supabase = createClient(SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY);

// Matched against the result's link AND its store name ("source"), because
// SerpAPI Google Shopping results often have no direct `link`.
const PREFERRED_RETAILERS = ["sephora", "ulta", "nordstrom", "macy", "boots", "target", "amazon"];

const clean = (s) => String(s || "").replace(/\s+/g, " ").trim();

function buildQueries(brand, name, category) {
  const b = clean(brand);
  const n = clean(name);
  const c = clean(category);
  // don't repeat the brand if the name already contains it
  const brandAndName = b && !n.toLowerCase().includes(b.toLowerCase()) ? `${b} ${n}` : n;
  const queries = [
    brandAndName,
    c && !brandAndName.toLowerCase().includes(c.toLowerCase()) ? `${brandAndName} ${c}` : null,
    b && c ? `${b} ${c}` : null, // e.g. "Fenty Beauty foundation" when the name is vague
  ];
  return [...new Set(queries.filter(Boolean))];
}

async function searchShopping(q) {
  const serpUrl = new URL("https://serpapi.com/search.json");
  serpUrl.searchParams.set("engine", "google_shopping");
  serpUrl.searchParams.set("q", q);
  serpUrl.searchParams.set("gl", "us"); // US store → USD prices
  serpUrl.searchParams.set("hl", "en");
  serpUrl.searchParams.set("api_key", SERPAPI_API_KEY);

  const serpRes = await fetch(serpUrl.toString());
  const data = await serpRes.json().catch(() => ({}));
  if (!serpRes.ok || data.error) {
    // e.g. quota exhausted / invalid key — log it so it's visible
    console.error("SerpAPI pricing error", serpRes.status, data.error || serpRes.statusText);
    // "no results" is reported as an error by SerpAPI — treat it as empty, not failure
    if (/hasn't returned any results/i.test(data.error || "")) return { items: [] };
    return { items: [], error: "SerpAPI request failed" };
  }
  return { items: data.shopping_results || [] };
}

const retailerText = (item) => `${item.link || ""} ${item.product_link || ""} ${item.source || ""}`.toLowerCase();

const hasPrice = (item) =>
  (typeof item.extracted_price === "number" && item.extracted_price > 0) || /\d/.test(item.price || "");

function formatPrice(item) {
  if (typeof item.extracted_price === "number" && item.extracted_price > 0) {
    return `$${item.extracted_price.toFixed(2)}`;
  }
  return item.price || null;
}

app.post("/product-pricing", async (req, res) => {
  const { tutorialProductId, name, brand, category } = req.body || {};
  if (!tutorialProductId || !name) {
    return res
      .status(400)
      .json({ error: "tutorialProductId and name are required" });
  }

  try {
    // Try from most to least specific — long/odd queries often return nothing.
    const queries = buildQueries(brand, name, category);

    let items = [];
    let usedQuery = null;
    for (const q of queries) {
      const result = await searchShopping(q);
      if (result.error) {
        return res.status(502).json({ error: result.error });
      }
      // only results that actually carry a price are useful
      items = result.items.filter(hasPrice);
      if (items.length) {
        usedQuery = q;
        break;
      }
    }

    if (!items.length) {
      console.log("No priced shopping results for", queries);
      return res.json({ ok: true, price: null, retailer: null, productUrl: null });
    }

    // Prefer trusted beauty retailers, otherwise the first priced result
    const best =
      items.find((item) => PREFERRED_RETAILERS.some((r) => retailerText(item).includes(r))) || items[0];

    const price = formatPrice(best);
    const productUrl = best.link || best.product_link || null;
    console.log(`Priced "${usedQuery}" → ${price} @ ${best.source || "?"}`);

    let retailer = null;
    if (best.source) {
      retailer = best.source;
    } else if (productUrl) {
      try {
        const u = new URL(productUrl);
        retailer = u.hostname.replace("www.", "");
      } catch {
        retailer = null;
      }
    }

    const { error: updateError } = await supabase
      .from("tutorial_products")
      .update({
        price: price,
        retailer: retailer,
        product_url: productUrl
      })
      .eq("id", tutorialProductId);

    if (updateError) {
      console.error("Supabase pricing update error", updateError.message);
      return res.status(500).json({ error: "Failed to update tutorial_products" });
    }

    return res.json({
      ok: true,
      price,
      retailer,
      productUrl
    });
  } catch (e) {
    console.error("product-pricing error", e);
    return res.status(500).json({ error: "Unexpected error" });
  }
});

const PORT = process.env.PORT || 3000;
app.listen(PORT, () => {
  console.log(`product-pricing-worker listening on ${PORT}`);
});
