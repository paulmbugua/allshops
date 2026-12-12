import 'package:flutter/material.dart';

import '../../core/api_client.dart';

typedef _Row = Map<String, dynamic>;

List<_Row> _rows(Object? value) => (value as List).cast<_Row>();

String? _quantityError(String? value) =>
    RegExp(r'^\d{1,9}(\.\d{1,4})?$').hasMatch(value?.trim() ?? '') &&
        (double.tryParse(value!.trim()) ?? 0) > 0
    ? null
    : 'Enter a positive quantity with up to four decimals.';

class ProductionForm extends StatefulWidget {
  const ProductionForm({
    super.key,
    required this.api,
    required this.root,
    this.editRecipe = false,
    this.batch,
  });

  final ApiClient api;
  final String root;
  final bool editRecipe;
  final Map<String, dynamic>? batch;

  @override
  State<ProductionForm> createState() => _ProductionFormState();
}

class _Material {
  _Material(this.productId, this.quantity);
  String? productId;
  String quantity;
  _Row? lot;
}

class _ProductionFormState extends State<ProductionForm> {
  final form = GlobalKey<FormState>();
  late final Future<_Row> options;
  final materials = <_Material>[];
  _Row? product;
  String? location;
  String code = '';
  String planned = '';
  String equipment = '';
  String note = '';
  String? error;
  bool saving = false;
  bool get issue => widget.batch != null;

  @override
  void initState() {
    super.initState();
    options = widget.api.get<_Row>('${widget.root}/options');
    if (issue) {
      final batch = widget.batch!;
      for (final part in _rows((batch['snapshot'] as Map)['recipe'])) {
        final required =
            double.parse('${batch['planned']}') *
            double.parse('${part['perUnit']}');
        materials.add(
          _Material(part['productId'] as String, required.toStringAsFixed(4)),
        );
      }
    }
  }

  void selectProduct(_Row? value) {
    setState(() {
      product = value;
      materials.clear();
      if (widget.editRecipe && value != null) {
        materials.addAll(
          _rows(value['recipe']).map(
            (part) =>
                _Material(part['productId'] as String, '${part['perUnit']}'),
          ),
        );
      }
    });
  }

  Future<void> save() async {
    if (saving || form.currentState?.validate() != true) return;
    if ((issue || widget.editRecipe) && materials.isEmpty) {
      setState(() => error = 'Add at least one material.');
      return;
    }
    if (issue && materials.any((line) => line.lot == null)) {
      setState(() => error = 'Choose a lot for every material issue.');
      return;
    }
    setState(() {
      saving = true;
      error = null;
    });
    try {
      if (issue) {
        await widget.api.post<_Row>(
          '${widget.root}/batches/${widget.batch!['id']}/start',
          data: {
            'materials': [
              for (final line in materials)
                {'lotId': line.lot!['id'], 'quantity': line.quantity.trim()},
            ],
            if (note.trim().isNotEmpty) 'note': note.trim(),
          },
        );
      } else if (widget.editRecipe) {
        await widget.api.patch<_Row>(
          '${widget.root}/specs/${product!['productId']}/recipe',
          data: {
            'revision': product!['revision'],
            'recipe': [
              for (final line in materials)
                {'productId': line.productId, 'perUnit': line.quantity.trim()},
            ],
          },
        );
      } else {
        await widget.api.post<_Row>(
          '${widget.root}/batches',
          data: {
            'code': code.trim(),
            'productId': product!['productId'],
            'locationId': location,
            'planned': planned.trim(),
            if (equipment.trim().isNotEmpty) 'equipmentRef': equipment.trim(),
            if (note.trim().isNotEmpty) 'operatorNotes': note.trim(),
          },
        );
      }
      if (mounted) Navigator.pop(context, true);
    } on Object catch (failure) {
      if (mounted) {
        setState(() {
          saving = false;
          error = apiErrorMessage(failure);
        });
      }
    }
  }

  Future<void> chooseLot(_Material material) async {
    final selected = await showDialog<_Row>(
      context: context,
      builder: (context) => _LotPicker(
        api: widget.api,
        path: '${widget.root}/lots',
        locationId: widget.batch!['locationId'] as String,
        productId: material.productId!,
      ),
    );
    if (mounted && selected != null) setState(() => material.lot = selected);
  }

  @override
  Widget build(BuildContext context) {
    final title = issue
        ? 'Issue materials and start'
        : widget.editRecipe
        ? 'Mixing recipes'
        : 'Plan batch';
    return Scaffold(
      appBar: AppBar(title: Text(title)),
      body: FutureBuilder<_Row>(
        future: options,
        builder: (context, snapshot) {
          if (snapshot.hasError) {
            return Center(child: Text(apiErrorMessage(snapshot.error!)));
          }
          if (!snapshot.hasData) {
            return const Center(child: CircularProgressIndicator());
          }
          final specs = _rows(snapshot.data!['specs']);
          final output = specs.where(
            (row) =>
                row['stage'] != 'INPUT' && row['product']['isActive'] == true,
          );
          final ingredients = specs.where(
            (row) =>
                row['productId'] != product?['productId'] &&
                (issue
                    ? _rows(
                        (widget.batch!['snapshot'] as Map)['recipe'],
                      ).any((part) => part['productId'] == row['productId'])
                    : row['stage'] != 'FINISHED' &&
                          row['product']['isActive'] == true),
          );
          return Form(
            key: form,
            child: ListView(
              padding: const EdgeInsets.all(16),
              children: [
                if (!issue)
                  DropdownButtonFormField<_Row>(
                    initialValue: product,
                    isExpanded: true,
                    decoration: const InputDecoration(labelText: 'Product'),
                    items: [
                      for (final row in output)
                        DropdownMenuItem(
                          value: row,
                          child: Text('${row['product']['name']}'),
                        ),
                    ],
                    validator: (value) =>
                        value == null ? 'Choose a product.' : null,
                    onChanged: saving ? null : selectProduct,
                  ),
                if (!issue && !widget.editRecipe) ...[
                  DropdownButtonFormField<String>(
                    isExpanded: true,
                    decoration: const InputDecoration(
                      labelText: 'Stock location',
                    ),
                    items: [
                      for (final row in _rows(snapshot.data!['locations']))
                        DropdownMenuItem(
                          value: row['id'] as String,
                          child: Text(
                            '${row['branch']['name']} · ${row['name']}',
                          ),
                        ),
                    ],
                    validator: (value) =>
                        value == null ? 'Choose a stock location.' : null,
                    onChanged: saving ? null : (value) => location = value,
                  ),
                  TextFormField(
                    decoration: const InputDecoration(labelText: 'Batch code'),
                    onChanged: (value) => code = value,
                    validator: (value) =>
                        RegExp(
                          r'^[A-Za-z0-9][A-Za-z0-9._-]{1,47}$',
                        ).hasMatch(value?.trim() ?? '')
                        ? null
                        : 'Enter 2–48 letters, numbers, dots, hyphens or underscores.',
                  ),
                  TextFormField(
                    decoration: const InputDecoration(
                      labelText: 'Planned output quantity',
                    ),
                    keyboardType: const TextInputType.numberWithOptions(
                      decimal: true,
                    ),
                    onChanged: (value) => planned = value,
                    validator: _quantityError,
                  ),
                  TextFormField(
                    decoration: const InputDecoration(
                      labelText: 'Tank, still or line',
                    ),
                    onChanged: (value) => equipment = value,
                    validator: (value) =>
                        product?['stage'] == 'BULK' &&
                            (value?.trim().length ?? 0) < 2
                        ? 'Enter the equipment reference.'
                        : null,
                  ),
                ],
                if (issue || (widget.editRecipe && product != null)) ...[
                  const SizedBox(height: 16),
                  Text(
                    issue
                        ? 'Choose the actual released lots at this stock location.'
                        : 'Set quantities per output unit. Changes apply to new batches.',
                  ),
                  for (final line in materials)
                    Card(
                      key: ObjectKey(line),
                      child: Padding(
                        padding: const EdgeInsets.all(12),
                        child: Column(
                          crossAxisAlignment: CrossAxisAlignment.stretch,
                          children: [
                            DropdownButtonFormField<String>(
                              initialValue:
                                  ingredients.any(
                                    (row) => row['productId'] == line.productId,
                                  )
                                  ? line.productId
                                  : null,
                              isExpanded: true,
                              decoration: const InputDecoration(
                                labelText: 'Component',
                              ),
                              items: [
                                for (final row in ingredients)
                                  DropdownMenuItem(
                                    value: row['productId'] as String,
                                    child: Text(
                                      '${row['product']['name']} (${row['product']['unit']['symbol']})',
                                    ),
                                  ),
                              ],
                              onChanged: saving
                                  ? null
                                  : (value) => setState(() {
                                      line.productId = value;
                                      line.lot = null;
                                    }),
                              validator: (value) =>
                                  value == null ? 'Choose a component.' : null,
                            ),
                            if (issue)
                              OutlinedButton(
                                onPressed: saving || line.productId == null
                                    ? null
                                    : () => chooseLot(line),
                                child: Text(
                                  line.lot == null
                                      ? 'Choose released lot'
                                      : '${line.lot!['supplierLot'] ?? line.lot!['code']}',
                                ),
                              ),
                            TextFormField(
                              initialValue: line.quantity,
                              decoration: InputDecoration(
                                labelText: issue
                                    ? 'Actual quantity'
                                    : 'Quantity per output unit',
                              ),
                              keyboardType:
                                  const TextInputType.numberWithOptions(
                                    decimal: true,
                                  ),
                              onChanged: (value) => line.quantity = value,
                              validator: _quantityError,
                            ),
                            TextButton(
                              onPressed: saving
                                  ? null
                                  : () =>
                                        setState(() => materials.remove(line)),
                              child: const Text('Remove'),
                            ),
                          ],
                        ),
                      ),
                    ),
                  OutlinedButton(
                    onPressed: saving || materials.length >= (issue ? 120 : 60)
                        ? null
                        : () => setState(
                            () => materials.add(_Material(null, '')),
                          ),
                    child: Text(issue ? 'Add another lot' : 'Add component'),
                  ),
                ],
                if (!widget.editRecipe)
                  TextFormField(
                    decoration: InputDecoration(
                      labelText: issue
                          ? 'Reason for recipe variance, if any'
                          : 'Operator notes',
                    ),
                    onChanged: (value) => note = value,
                  ),
                if (error != null)
                  Padding(
                    padding: const EdgeInsets.symmetric(vertical: 12),
                    child: Text(
                      error!,
                      style: TextStyle(
                        color: Theme.of(context).colorScheme.error,
                      ),
                    ),
                  ),
                const SizedBox(height: 16),
                FilledButton(
                  onPressed: saving ? null : save,
                  child: Text(
                    saving
                        ? 'Saving…'
                        : widget.editRecipe
                        ? 'Save recipe'
                        : title,
                  ),
                ),
              ],
            ),
          );
        },
      ),
    );
  }
}

class _LotPicker extends StatefulWidget {
  const _LotPicker({
    required this.api,
    required this.path,
    required this.locationId,
    required this.productId,
  });
  final ApiClient api;
  final String path;
  final String locationId;
  final String productId;

  @override
  State<_LotPicker> createState() => _LotPickerState();
}

class _LotPickerState extends State<_LotPicker> {
  late Future<_Row> lots;
  @override
  void initState() {
    super.initState();
    lots = fetch('');
  }

  Future<_Row> fetch(String search) => widget.api.get(
    widget.path,
    query: {
      'locationId': widget.locationId,
      'productId': widget.productId,
      'available': 'yes',
      'search': search.trim(),
    },
  );

  @override
  Widget build(BuildContext context) => AlertDialog(
    title: const Text('Released lots'),
    content: SizedBox(
      width: 420,
      height: 340,
      child: Column(
        children: [
          TextField(
            textInputAction: TextInputAction.search,
            decoration: const InputDecoration(
              labelText: 'Find lot or supplier code',
            ),
            onSubmitted: (search) => setState(() => lots = fetch(search)),
          ),
          Expanded(
            child: FutureBuilder<_Row>(
              future: lots,
              builder: (context, snapshot) {
                if (snapshot.connectionState != ConnectionState.done) {
                  return const Center(child: CircularProgressIndicator());
                }
                if (snapshot.hasError) {
                  return Text(apiErrorMessage(snapshot.error!));
                }
                final available = _rows(snapshot.data!['items'])
                    .where(
                      (lot) =>
                          lot['batchId'] != null || lot['supplierLot'] != null,
                    )
                    .toList();
                if (available.isEmpty) {
                  return const Text('No eligible lots match.');
                }
                return ListView(
                  children: [
                    for (final lot in available)
                      ListTile(
                        title: Text('${lot['supplierLot'] ?? lot['code']}'),
                        subtitle: Text(
                          '${(lot['stock'] as List).first['quantity']} available',
                        ),
                        onTap: () => Navigator.pop(context, lot),
                      ),
                  ],
                );
              },
            ),
          ),
        ],
      ),
    ),
    actions: [
      TextButton(
        onPressed: () => Navigator.pop(context),
        child: const Text('Cancel'),
      ),
    ],
  );
}
