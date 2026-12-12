# Distillery onboarding

In business settings, select **Factory / manufacturing (including distillery)**. Open **Manufacturing** from the web menu. Factory and bakery businesses use the same manufacturing ledger. Enable lot control only on the SKUs you want to manage through production.

## Prepare the plant

1. Create the plant and depot branches and their stock locations. The branch's default stock location serves its POS. Use a separate stock-tracked SKU for every pack size, with negative stock disabled. Bulk SKUs use litres. Set up raw materials and packaging before setting up bulk and finished products.
2. Create each recipe in **SKU setup** and enter material quantities per output unit. Configure the ABV range, package volume, product permit reference, and stamp requirement for each applicable finished SKU. Recipe and release settings are captured when a batch is planned.
3. In **Settings → Users**, assign **Production Engineer** with **All branches** so the engineer can edit shared mixing recipes and run batches. Assign **Quality Reviewer** to a different account. Scope the reviewer to the plant for local releases or choose **All branches** for recalls across branches. A SKU administrator sets the manufacturing stage, ABV limits, pack size, permit references, and excise requirements.
4. Reconcile existing inventory before enabling controls. For an existing SKU with nonzero stock, plan the cutover with the inventory team or use a new SKU. Bring opening raw materials in via **Opening stock**, then record the source lot and inventory count or inspection reference.

## Run a batch

1. Receive goods from the purchase and identify the supplier lot against the receipt in **Manufacturing → Lots**. When the delivery contains different supplier lots for one SKU, post each lot as a separate receipt against the purchase. Record the goods-received or inspection reference and expiry where applicable.
2. Use **Manufacturing → Recipes** on web or **Mixing recipes** on Android to update component quantities for an existing production SKU. A change applies to newly planned batches. Plan a bulk batch with its tank, still or line reference, issue the exact input lots, and record output, measured ABV, and yield variance. A different reviewer releases the batch from quality hold.
3. Plan the bottling batch against the released bulk lot and the actual packaging lots. In **Excise stamps**, enter the packet received from EGMS. For a stamped SKU, quality records the EGMS activation reference and one applied stamp per package before releasing stock.
4. Transfer released goods to the selling branch's default stock location. POS allocates the earliest expiring released lot first, then the oldest lot. Pick the physical stock in that order. Keep lot codes visible on shelf, carton, or pallet labels. Use online checkout for lot-controlled products.
5. For a physical return, record the refund with **Restock** cleared and isolate the returned goods. Use **Lots** to review traceability and record write-offs on the applicable stock. A recall blocks the selected lot and downstream output lots and creates an operational alert. The alert supports the response by the quality team.

## Compliance records

- Download the batch PDF and monthly production CSV. Reconcile packs, ABV, litres of pure alcohol, stamp usage and stock issues against the plant's records. The CSV is an internal register.
- Keep the valid KRA excise licence, relevant KEBS approvals, and other site and product permits with the business. The product permit field records a reference supplied by the operator.
- Use KRA EGMS for official stamp ordering, activation, and returns. Confirm the reporting and payment treatment for the specific product with the distillery's compliance team, then file and remit through KRA. Configure eTIMS separately for invoices.
- This workflow uses staff entry for lab readings, equipment references, and EGMS confirmations. Automatic connections need approved interfaces for the client's lab equipment, production line, and KRA account.

[KRA excise duty guidance](https://www.kra.go.ke/business/companies-partnerships/companies-partnerships-pin-taxes/excise-duty) · [KEBS product certification FAQ](https://www.kebs.org/wp-content/uploads/2024/11/FAQs-Quality-Assurance.pdf)
