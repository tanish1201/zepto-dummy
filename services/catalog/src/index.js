const express = require("express");
const { products } = require("./products");

const app = express();

app.get("/health", (_req, res) => res.json({ service: "catalog", status: "ok" }));
app.get("/products", (req, res) => {
  const query = String(req.query.q || "").trim().toLowerCase();
  const category = String(req.query.category || "").trim().toLowerCase();
  const selected = products.filter((product) => {
    const matchesQuery = !query || `${product.name} ${product.brand} ${product.category}`.toLowerCase().includes(query);
    return matchesQuery && (!category || product.category.toLowerCase() === category);
  });
  res.json({ products: selected });
});
app.get("/categories", (_req, res) => {
  res.json({ categories: [...new Set(products.map((product) => product.category))] });
});

const port = Number(process.env.CATALOG_PORT || 4002);
app.listen(port, () => console.log(`Catalog service listening on ${port}`));
