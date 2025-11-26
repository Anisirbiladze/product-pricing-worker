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

app.post("/product-pricing", async (req, res) => {
  const { tutorialProductId, name, brand, category } = req.body || {};
  if (!tutorialProductId || !name) {
    return res
      .status(400)
      .json({ error: "tutorialProductId and name are required" });
  }

  try {
    const queryParts = [brand, name, category, "makeup"].filter(Boolean);
    const q = queryParts.join(" ");

    const serpUrl = new URL("https://serpapi.com/search.json");
    serpUrl.searchParams.set("engine", "google_shopping");
    serpUrl.searchParams.set("q", q);
    serpUrl.searchParams.set("api_key", SERPAPI_API_KEY);

    const serpRes = await fetch(serpUrl.toString());
    if (!serpRes.ok) {
      console.error("SerpAPI pricing error", serpRes.status, serpRes.statusText);
      return res.status(500).json({ error: "SerpAPI request failed" });
    }

    const serpData = await serpRes.json();
    const items = serpData.shopping_results || [];

    if (!items.length) {
      console.log("No shopping results for", q);
      return res.json({ ok: true, price: null, retailer: null, productUrl: null });
    }

    const preferredDomains = [
      "sephora.com",
      "ulta.com",
      "nordstrom.com",
      "macys.com",
      "boots.com"
    ];

    let best = null;

    for (const item of items) {
      const link = item.link || "";
      if (preferredDomains.some((d) => link.includes(d))) {
        best = item;
        break;
      }
    }

    if (!best) {
      best = items[0];
    }

    const price = best.extracted_price
      ? `$${best.extracted_price.toFixed(2)}`
      : best.price || null;

    const productUrl = best.link || null;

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
