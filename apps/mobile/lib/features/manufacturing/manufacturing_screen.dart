import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../app.dart';
import '../../core/api_client.dart';
import '../../core/models.dart';
import '../modules/print_centre.dart';
import 'production_forms.dart';

const _status = {
  'DRAFT': 'Planned',
  'RUNNING': 'In production',
  'QC_HOLD': 'Quality hold',
  'RELEASED': 'Released',
  'REJECTED': 'Rejected',
  'CANCELLED': 'Cancelled',
  'RECALLED': 'Recalled',
};

class ManufacturingScreen extends ConsumerStatefulWidget {
  const ManufacturingScreen({super.key, required this.membership});
  final Membership membership;

  @override
  ConsumerState<ManufacturingScreen> createState() =>
      _ManufacturingScreenState();
}

class _ManufacturingScreenState extends ConsumerState<ManufacturingScreen> {
  int page = 1;
  bool showLots = false;
  String? batchStatus;
  String search = '';
  late Future<Map<String, dynamic>> records;
  ApiClient get api => ref.read(apiProvider);
  String get root =>
      '/organizations/${widget.membership.organizationId}/manufacturing';

  Future<Map<String, dynamic>> fetch() => api.get(
    '$root/${showLots ? 'lots' : 'batches'}',
    query: {
      'page': page,
      if (search.isNotEmpty) 'search': search,
      if (!showLots && batchStatus != null) 'status': batchStatus,
    },
  );

  @override
  void initState() {
    super.initState();
    if (widget.membership.hasPermission('manufacturing.quality') &&
        !widget.membership.hasPermission('manufacturing.run')) {
      batchStatus = 'QC_HOLD';
    }
    records = fetch();
  }

  Future<void> openForm({bool editRecipe = false}) async {
    final saved = await Navigator.push<bool>(
      context,
      MaterialPageRoute(
        builder: (_) =>
            ProductionForm(api: api, root: root, editRecipe: editRecipe),
      ),
    );
    if (mounted && saved == true) setState(() => records = fetch());
  }

  @override
  Widget build(BuildContext context) => Scaffold(
    appBar: AppBar(
      title: const Text('Manufacturing'),
      actions: [
        IconButton(
          tooltip: 'Refresh records',
          icon: const Icon(Icons.refresh),
          onPressed: () => setState(() => records = fetch()),
        ),
      ],
    ),
    body: Column(
      children: [
        if (!showLots)
          Padding(
            padding: const EdgeInsets.fromLTRB(12, 8, 12, 0),
            child: Wrap(
              spacing: 8,
              children: [
                if (widget.membership.hasPermission('manufacturing.run'))
                  FilledButton.icon(
                    onPressed: () => openForm(),
                    icon: const Icon(Icons.add),
                    label: const Text('Plan batch'),
                  ),
                if (widget.membership.branchId == null &&
                    (widget.membership.hasPermission(
                          'manufacturing.recipe.edit',
                        ) ||
                        widget.membership.hasPermission(
                          'manufacturing.configure',
                        )))
                  OutlinedButton.icon(
                    onPressed: () => openForm(editRecipe: true),
                    icon: const Icon(Icons.edit_outlined),
                    label: const Text('Mixing recipes'),
                  ),
              ],
            ),
          ),
        Padding(
          padding: const EdgeInsets.all(12),
          child: SegmentedButton<bool>(
            segments: const [
              ButtonSegment(
                value: false,
                label: Text('Batches'),
                icon: Icon(Icons.precision_manufacturing_outlined),
              ),
              ButtonSegment(
                value: true,
                label: Text('Lots'),
                icon: Icon(Icons.inventory_2_outlined),
              ),
            ],
            selected: {showLots},
            onSelectionChanged: (selection) => setState(() {
              showLots = selection.first;
              page = 1;
              records = fetch();
            }),
          ),
        ),
        Padding(
          padding: const EdgeInsets.symmetric(horizontal: 16),
          child: TextField(
            decoration: InputDecoration(
              labelText: showLots
                  ? 'Find lot or supplier reference'
                  : 'Find batch or product',
              prefixIcon: const Icon(Icons.search),
              helperText: 'Enter a search and press done',
            ),
            textInputAction: TextInputAction.search,
            onSubmitted: (value) => setState(() {
              search = value.trim();
              page = 1;
              records = fetch();
            }),
          ),
        ),
        if (!showLots)
          Padding(
            padding: const EdgeInsets.fromLTRB(16, 8, 16, 0),
            child: DropdownButtonFormField<String>(
              initialValue: batchStatus ?? '',
              decoration: const InputDecoration(labelText: 'Batch status'),
              items: [
                const DropdownMenuItem(value: '', child: Text('All statuses')),
                for (final item in _status.entries)
                  DropdownMenuItem(value: item.key, child: Text(item.value)),
              ],
              onChanged: (value) => setState(() {
                batchStatus = value?.isEmpty == true ? null : value;
                page = 1;
                records = fetch();
              }),
            ),
          ),
        Expanded(
          child: FutureBuilder<Map<String, dynamic>>(
            future: records,
            builder: (context, snapshot) {
              if (snapshot.connectionState != ConnectionState.done) {
                return const Center(child: CircularProgressIndicator());
              }
              if (snapshot.hasError) {
                return Center(child: Text(apiErrorMessage(snapshot.error!)));
              }
              final rows = snapshot.data?['items'] as List? ?? [];
              final total = snapshot.data?['total'] as int? ?? 0;
              if (rows.isEmpty) {
                return const Center(
                  child: Text('No records match the filters.'),
                );
              }
              return ListView(
                padding: const EdgeInsets.all(16),
                children: [
                  for (final row in rows)
                    Card(
                      child: ListTile(
                        title: Text(
                          showLots
                              ? '${row['supplierLot'] ?? row['code']}'
                              : '${row['code']} · ${row['productName']}',
                        ),
                        subtitle: Text(
                          _status[row['status']] ?? '${row['status']}',
                        ),
                        trailing: const Icon(Icons.chevron_right),
                        onTap: () async {
                          final id = row['id'] as String;
                          final navigator = Navigator.of(context);
                          await navigator.push<void>(
                            MaterialPageRoute(
                              builder: (_) => _RecordScreen(
                                path: showLots
                                    ? '$root/lots/$id/trace'
                                    : '$root/batches/$id',
                                apiRoot: root,
                                membership: widget.membership,
                                isLot: showLots,
                              ),
                            ),
                          );
                          if (mounted) setState(() => records = fetch());
                        },
                      ),
                    ),
                  Row(
                    mainAxisAlignment: MainAxisAlignment.spaceBetween,
                    children: [
                      TextButton(
                        onPressed: page <= 1
                            ? null
                            : () => setState(() {
                                page--;
                                records = fetch();
                              }),
                        child: const Text('Previous'),
                      ),
                      Text('Page $page'),
                      TextButton(
                        onPressed: total <= page * (showLots ? 60 : 30)
                            ? null
                            : () => setState(() {
                                page++;
                                records = fetch();
                              }),
                        child: const Text('Next'),
                      ),
                    ],
                  ),
                ],
              );
            },
          ),
        ),
      ],
    ),
  );
}

class _RecordScreen extends ConsumerStatefulWidget {
  const _RecordScreen({
    required this.path,
    required this.apiRoot,
    required this.membership,
    required this.isLot,
  });
  final String path;
  final String apiRoot;
  final Membership membership;
  final bool isLot;

  @override
  ConsumerState<_RecordScreen> createState() => _RecordScreenState();
}

class _RecordScreenState extends ConsumerState<_RecordScreen> {
  late Future<Map<String, dynamic>> record;
  ApiClient get api => ref.read(apiProvider);

  @override
  void initState() {
    super.initState();
    record = api.get(widget.path);
  }

  Future<void> _operation(Map<String, dynamic> row, String type) async {
    final snapshot = row['snapshot'] as Map;
    var reference = '';
    var actual = '';
    var abv = '';
    var note = '';
    var activation = '';
    String? packet;
    var decision = 'RELEASE';
    final output = type == 'complete';
    List<dynamic> stamps = [];
    if (!output && snapshot['stampRequired'] == true) {
      try {
        stamps = (await api.get<List<dynamic>>('${widget.apiRoot}/stamps'))
            .where(
              (stamp) =>
                  stamp['productId'] == row['productId'] &&
                  stamp['branchId'] == row['branchId'],
            )
            .toList();
      } on Object catch (error) {
        if (!mounted) return;
        ScaffoldMessenger.of(
          context,
        ).showSnackBar(SnackBar(content: Text(apiErrorMessage(error))));
        return;
      }
    }
    if (!mounted) return;
    final form = GlobalKey<FormState>();
    final selected = await showDialog<Map<String, dynamic>>(
      context: context,
      builder: (dialog) => StatefulBuilder(
        builder: (context, update) => AlertDialog(
          title: Text(output ? 'Record output' : 'Quality decision'),
          content: SingleChildScrollView(
            child: Form(
              key: form,
              child: Column(
                mainAxisSize: MainAxisSize.min,
                children: [
                  if (output) ...[
                    _Field(
                      onChanged: (value) => actual = value,
                      label: 'Actual output units',
                      required: true,
                      numeric: true,
                    ),
                    _Field(
                      onChanged: (value) => abv = value,
                      label: 'Measured ABV %',
                      required: snapshot['minAbvBps'] != null,
                      numeric: true,
                    ),
                  ] else ...[
                    DropdownButtonFormField<String>(
                      initialValue: decision,
                      decoration: const InputDecoration(labelText: 'Decision'),
                      items: const [
                        DropdownMenuItem(
                          value: 'RELEASE',
                          child: Text('Release to stock'),
                        ),
                        DropdownMenuItem(
                          value: 'REJECT',
                          child: Text('Reject'),
                        ),
                      ],
                      onChanged: (value) =>
                          update(() => decision = value ?? 'RELEASE'),
                    ),
                    _Field(
                      onChanged: (value) => reference = value,
                      label: 'QA or lab report reference',
                      required: true,
                    ),
                    if (decision == 'RELEASE' &&
                        snapshot['stampRequired'] == true) ...[
                      DropdownButtonFormField<String>(
                        initialValue: packet,
                        decoration: const InputDecoration(
                          labelText: 'EGMS stamp packet',
                        ),
                        items: [
                          for (final stamp in stamps)
                            DropdownMenuItem(
                              value: stamp['id'] as String,
                              child: Text('${stamp['egmsPack']}'),
                            ),
                        ],
                        validator: (value) => value == null
                            ? 'Choose an EGMS stamp packet.'
                            : null,
                        onChanged: (value) => update(() => packet = value),
                      ),
                      _Field(
                        onChanged: (value) => activation = value,
                        label: 'EGMS activation reference',
                        required: true,
                      ),
                    ],
                  ],
                  _Field(
                    onChanged: (value) => note = value,
                    label: output
                        ? 'Yield variance or production notes'
                        : 'Quality findings or disposition',
                    required: !output,
                  ),
                ],
              ),
            ),
          ),
          actions: [
            TextButton(
              onPressed: () => Navigator.pop(dialog),
              child: const Text('Cancel'),
            ),
            FilledButton(
              onPressed: () {
                if (form.currentState?.validate() != true) return;
                final noteValue = note.trim();
                final measured = double.tryParse(abv.trim());
                final selected = output
                    ? <String, dynamic>{
                        'actual': actual.trim(),
                        if (measured != null)
                          'abvBps': (measured * 100).round(),
                        if (noteValue.isNotEmpty) 'note': noteValue,
                      }
                    : <String, dynamic>{
                        'decision': decision,
                        'qualityRef': reference.trim(),
                        'note': noteValue,
                        if (decision == 'RELEASE' &&
                            snapshot['stampRequired'] == true) ...{
                          'stampStockId': packet,
                          'stampsApplied': int.tryParse('${row['actual']}'),
                          'activationRef': activation.trim(),
                        },
                      };
                Navigator.pop(dialog, selected);
              },
              child: const Text('Save'),
            ),
          ],
        ),
      ),
    );
    if (selected == null || !mounted) return;
    try {
      await api.post<Map<String, dynamic>>(
        '${widget.path}/$type',
        data: selected,
      );
      if (mounted) setState(() => record = api.get(widget.path));
    } on Object catch (error) {
      if (mounted) {
        ScaffoldMessenger.of(
          context,
        ).showSnackBar(SnackBar(content: Text(apiErrorMessage(error))));
      }
    }
  }

  @override
  Widget build(BuildContext context) => Scaffold(
    appBar: AppBar(
      title: Text(widget.isLot ? 'Lot traceability' : 'Batch record'),
    ),
    body: FutureBuilder<Map<String, dynamic>>(
      future: record,
      builder: (context, snapshot) {
        if (snapshot.connectionState != ConnectionState.done) {
          return const Center(child: CircularProgressIndicator());
        }
        if (snapshot.hasError) {
          return Center(child: Text(apiErrorMessage(snapshot.error!)));
        }
        final row = snapshot.data!;
        if (widget.isLot) {
          final lot = row['lot'] as Map;
          return ListView(
            padding: const EdgeInsets.all(16),
            children: [
              Text(
                '${lot['supplierLot'] ?? lot['code']}',
                style: Theme.of(context).textTheme.headlineSmall,
              ),
              Text(_status[lot['status']] ?? '${lot['status']}'),
              if (lot['intakeRef'] != null)
                ListTile(
                  title: const Text('Intake reference'),
                  subtitle: Text('${lot['intakeRef']}'),
                ),
              for (final group in const [
                ('purchases', 'Purchases', 'purchaseNumber'),
                ('batches', 'Production', 'code'),
                ('transfers', 'Transfers', 'transferNumber'),
                ('sales', 'Sales', 'invoiceNumber'),
              ])
                if ((row[group.$1] as List).isNotEmpty)
                  ExpansionTile(
                    title: Text(group.$2),
                    children: [
                      for (final item in row[group.$1] as List)
                        ListTile(
                          title: Text(
                            '${item[group.$3] ?? 'Recorded transaction'}',
                          ),
                          subtitle: Text(
                            '${item['customerName'] ?? item['supplier']?['name'] ?? _status[item['status']] ?? ''}',
                          ),
                        ),
                    ],
                  ),
            ],
          );
        }
        final status = row['status'];
        return ListView(
          padding: const EdgeInsets.all(16),
          children: [
            Text(
              '${row['code']} · ${row['productName']}',
              style: Theme.of(context).textTheme.headlineSmall,
            ),
            Text(_status[status] ?? '$status'),
            if (row['equipmentRef'] != null)
              ListTile(
                title: const Text('Equipment or tank'),
                subtitle: Text('${row['equipmentRef']}'),
              ),
            ListTile(
              title: const Text('Planned / actual'),
              subtitle: Text(
                '${row['planned']} / ${row['actual'] ?? 'Pending'}',
              ),
            ),
            if (row['abvBps'] is num)
              ListTile(
                title: const Text('Alcohol strength'),
                subtitle: Text('${(row['abvBps'] as num) / 100}% ABV'),
              ),
            if (row['alcoholLitres'] != null)
              ListTile(
                title: const Text('Litres of pure alcohol'),
                subtitle: Text('${row['alcoholLitres']} L'),
              ),
            if (row['qualityRef'] != null)
              ListTile(
                title: const Text('Quality reference'),
                subtitle: Text('${row['qualityRef']}'),
              ),
            if (status == 'DRAFT' &&
                widget.membership.hasPermission('manufacturing.run'))
              FilledButton(
                onPressed: () async {
                  final saved = await Navigator.push<bool>(
                    context,
                    MaterialPageRoute(
                      builder: (_) => ProductionForm(
                        api: api,
                        root: widget.apiRoot,
                        batch: row,
                      ),
                    ),
                  );
                  if (mounted && saved == true) {
                    setState(() => record = api.get(widget.path));
                  }
                },
                child: const Text('Issue materials and start'),
              ),
            if (status == 'RUNNING' &&
                widget.membership.hasPermission('manufacturing.run'))
              FilledButton(
                onPressed: () => _operation(row, 'complete'),
                child: const Text('Record output and hold for quality'),
              ),
            if (status == 'QC_HOLD' &&
                widget.membership.hasPermission('manufacturing.quality'))
              FilledButton(
                onPressed: () => _operation(row, 'review'),
                child: const Text('Review for release'),
              ),
            OutlinedButton.icon(
              onPressed: () {
                final client = api;
                Navigator.push<void>(
                  context,
                  MaterialPageRoute(
                    builder: (_) => PdfDocumentScreen(
                      api: client,
                      path: '${widget.path}/record.pdf',
                      title: 'Batch ${row['code']}',
                    ),
                  ),
                );
              },
              icon: const Icon(Icons.picture_as_pdf_outlined),
              label: const Text('Open printable batch record'),
            ),
            if ((row['inputs'] as List).isNotEmpty)
              ExpansionTile(
                title: const Text('Materials issued'),
                children: [
                  for (final input in row['inputs'] as List)
                    ListTile(
                      title: Text('${input['movement']['product']['name']}'),
                      subtitle: Text(
                        '${input['lot']['supplierLot'] ?? input['lot']['code']} · ${input['quantity']}',
                      ),
                    ),
                ],
              ),
            ExpansionTile(
              title: const Text('Batch history'),
              children: [
                for (final event in row['events'] as List)
                  ListTile(
                    title: Text(
                      '${event['action']}'.replaceAll('_', ' ').toLowerCase(),
                    ),
                    subtitle: event['details'] == null
                        ? null
                        : Text('${event['details']}'),
                  ),
              ],
            ),
          ],
        );
      },
    ),
  );
}

class _Field extends StatelessWidget {
  const _Field({
    required this.onChanged,
    required this.label,
    this.required = false,
    this.numeric = false,
  });
  final ValueChanged<String> onChanged;
  final String label;
  final bool required;
  final bool numeric;

  @override
  Widget build(BuildContext context) => TextFormField(
    onChanged: onChanged,
    keyboardType: numeric
        ? const TextInputType.numberWithOptions(decimal: true)
        : TextInputType.text,
    decoration: InputDecoration(labelText: label),
    validator: (value) {
      final text = value?.trim() ?? '';
      if (required && text.isEmpty) return 'Enter $label.';
      if (numeric &&
          text.isNotEmpty &&
          (double.tryParse(text)?.isFinite != true)) {
        return 'Enter a valid number.';
      }
      return null;
    },
  );
}
