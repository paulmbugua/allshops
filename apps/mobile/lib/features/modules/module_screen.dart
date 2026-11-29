import 'dart:io';

import 'package:flutter/material.dart';
import 'print_centre.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:image_picker/image_picker.dart';
import '../../app.dart';
import '../../core/api_client.dart';
import '../../core/models.dart';
import 'module_config.dart';

class ModuleScreen extends ConsumerStatefulWidget {
  const ModuleScreen({
    super.key,
    required this.membership,
    required this.title,
    required this.path,
  });
  final Membership membership;
  final String title;
  final String path;
  @override
  ConsumerState<ModuleScreen> createState() => _ModuleScreenState();
}

class _ModuleScreenState extends ConsumerState<ModuleScreen> {
  late final ModuleConfig config;
  Future<dynamic>? data;
  String query = '';

  String get base =>
      '/organizations/${widget.membership.organizationId}/${config.path}';
  bool get canCreate {
    final permission = moduleCreatePermission(config.path);
    return config.createFields.isNotEmpty &&
        (permission == null || widget.membership.hasPermission(permission)) &&
        (config.path != 'users' ||
            widget.membership.hasPermission('role.assign'));
  }

  @override
  void initState() {
    super.initState();
    config = configFor(widget.path, widget.title);
    _reload();
  }

  void _reload() => data = ref.read(apiProvider).get<dynamic>(base);
  Future<void> _refresh() async {
    setState(_reload);
    await data;
  }

  @override
  Widget build(BuildContext context) => Scaffold(
    appBar: AppBar(
      title: Text(
        translateLabel(context, config.title),
        style: const TextStyle(fontWeight: FontWeight.w900),
      ),
      actions: [
        IconButton(
          onPressed: _refresh,
          icon: const Icon(Icons.refresh_rounded),
        ),
      ],
    ),
    floatingActionButton: !canCreate
        ? null
        : FloatingActionButton.extended(
            backgroundColor: config.color,
            foregroundColor: Colors.white,
            onPressed: _create,
            icon: const Icon(Icons.add_rounded),
            label: Text(tr(context, 'New', 'Mpya')),
          ),
    body: FutureBuilder<dynamic>(
      future: data,
      builder: (context, snapshot) {
        if (snapshot.connectionState != ConnectionState.done) {
          return const Center(child: CircularProgressIndicator());
        }
        if (snapshot.hasError) {
          return _Message(
            icon: Icons.cloud_off_rounded,
            title: 'Could not load ${config.title}',
            copy: apiErrorMessage(snapshot.error!),
            onRetry: () => setState(_reload),
          );
        }
        final rows = _rows(snapshot.data);
        final filtered = query.isEmpty
            ? rows
            : rows
                  .where(
                    (row) => row.values.any(
                      (value) => value.toString().toLowerCase().contains(query),
                    ),
                  )
                  .toList();
        return Column(
          children: [
            if (config.searchable && rows.length > 4)
              Padding(
                padding: const EdgeInsets.fromLTRB(20, 12, 20, 4),
                child: SearchBar(
                  hintText: 'Search ${config.title.toLowerCase()}',
                  leading: const Icon(Icons.search),
                  onChanged: (value) =>
                      setState(() => query = value.trim().toLowerCase()),
                ),
              ),
            Expanded(
              child: filtered.isEmpty
                  ? _Message(
                      icon: Icons.inbox_outlined,
                      title: query.isEmpty ? 'Nothing here yet' : 'No matches',
                      copy: query.isEmpty
                          ? (config.createFields.isEmpty
                                ? 'No records are available.'
                                : 'Tap New to create the first record.')
                          : 'Try another search.',
                      onRetry: null,
                    )
                  : RefreshIndicator(
                      onRefresh: _refresh,
                      child: ListView.separated(
                        padding: const EdgeInsets.fromLTRB(20, 14, 20, 96),
                        itemCount: filtered.length,
                        separatorBuilder: (_, _) => const SizedBox(height: 10),
                        itemBuilder: (_, index) => _RecordCard(
                          config: config,
                          row: filtered[index],
                          onTap: () => _open(filtered[index]),
                        ),
                      ),
                    ),
            ),
          ],
        );
      },
    ),
  );

  List<Map<String, dynamic>> _rows(dynamic value) {
    dynamic source = value;
    if (value is Map && value['items'] is List) source = value['items'];
    if (source is List) {
      return source
          .map(
            (row) =>
                row is Map ? Map<String, dynamic>.from(row) : {'value': row},
          )
          .toList();
    }
    if (source is Map) return [Map<String, dynamic>.from(source)];
    return source == null
        ? []
        : [
            {'value': source},
          ];
  }

  String? _id(Map<String, dynamic> row) {
    for (final key in config.idKeys) {
      if (row[key] != null) return row[key].toString();
    }
    return null;
  }

  Future<void> _open(Map<String, dynamic> row) async {
    var record = row;
    final id = _id(row);
    if (config.detail && id != null) {
      try {
        final detail = await ref.read(apiProvider).get<dynamic>('$base/$id');
        if (detail is Map) record = Map<String, dynamic>.from(detail);
      } catch (_) {
        /* list data is still useful */
      }
    }
    if (!mounted) return;
    await showModalBottomSheet<void>(
      context: context,
      isScrollControlled: true,
      showDragHandle: true,
      builder: (_) => _RecordSheet(
        membership: widget.membership,
        config: config,
        record: record,
        recordId: id,
        base: base,
      ),
    );
    if (mounted) setState(_reload);
  }

  Future<void> _create() async {
    await showModalBottomSheet<bool>(
      context: context,
      isScrollControlled: true,
      showDragHandle: true,
      builder: (_) => _CreateSheet(
        config: config,
        base: base,
        organizationId: widget.membership.organizationId,
      ),
    );
    if (mounted) setState(_reload);
  }
}

class _RecordCard extends StatelessWidget {
  const _RecordCard({
    required this.config,
    required this.row,
    required this.onTap,
  });
  final ModuleConfig config;
  final Map<String, dynamic> row;
  final VoidCallback onTap;
  @override
  Widget build(BuildContext context) {
    final heading =
        row['name'] ??
        row['displayName'] ??
        (row['user'] is Map ? row['user']['name'] : null) ??
        row['saleNumber'] ??
        row['purchaseNumber'] ??
        row['customerName'] ??
        row['title'] ??
        row['code'] ??
        row['productName'] ??
        config.title;
    final subtitles = config.subtitleKeys
        .where((key) => row[key] != null && row[key].toString().isNotEmpty)
        .map((key) => prettyValue(row[key]))
        .take(2)
        .join('  •  ');
    final amount =
        row['totalMinor'] ?? row['amountMinor'] ?? row['balanceMinor'];
    return Card(
      child: InkWell(
        borderRadius: BorderRadius.circular(20),
        onTap: onTap,
        child: Padding(
          padding: const EdgeInsets.all(16),
          child: Row(
            children: [
              Container(
                width: 46,
                height: 46,
                decoration: BoxDecoration(
                  color: config.color.withValues(alpha: .13),
                  borderRadius: BorderRadius.circular(14),
                ),
                child: Icon(config.icon, color: config.color),
              ),
              const SizedBox(width: 14),
              Expanded(
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    Text(
                      heading.toString(),
                      maxLines: 1,
                      overflow: TextOverflow.ellipsis,
                      style: const TextStyle(
                        fontWeight: FontWeight.w900,
                        fontSize: 15,
                      ),
                    ),
                    if (subtitles.isNotEmpty)
                      Padding(
                        padding: const EdgeInsets.only(top: 4),
                        child: Text(
                          subtitles,
                          maxLines: 2,
                          overflow: TextOverflow.ellipsis,
                          style: const TextStyle(
                            color: Colors.blueGrey,
                            fontSize: 12,
                          ),
                        ),
                      ),
                  ],
                ),
              ),
              if (amount is num)
                Text(
                  'KES ${(amount / 100).toStringAsFixed(2)}',
                  style: TextStyle(
                    color: config.color,
                    fontWeight: FontWeight.w900,
                  ),
                )
              else
                const Icon(Icons.chevron_right_rounded),
            ],
          ),
        ),
      ),
    );
  }
}

class _RecordSheet extends ConsumerStatefulWidget {
  const _RecordSheet({
    required this.config,
    required this.record,
    required this.recordId,
    required this.base,
    required this.membership,
  });
  final ModuleConfig config;
  final Map<String, dynamic> record;
  final String? recordId;
  final String base;
  final Membership membership;
  @override
  ConsumerState<_RecordSheet> createState() => _RecordSheetState();
}

class _RecordSheetState extends ConsumerState<_RecordSheet> {
  bool busy = false;
  String? error;
  @override
  Widget build(BuildContext context) {
    final status = widget.record['status']?.toString();
    final actions = widget.recordId == null
        ? const <RecordAction>[]
        : widget.config.actions
              .where(
                (a) =>
                    (a.permission == null ||
                        widget.membership.hasPermission(a.permission!)) &&
                    (a.allowedStatuses.isEmpty ||
                        a.allowedStatuses.contains(status)) &&
                    a.visibleWhen.entries.every(
                      (condition) =>
                          widget.record[condition.key] == condition.value,
                    ),
              )
              .toList();
    final updatePermission = moduleUpdatePermission(widget.config.path);
    final canEdit =
        widget.recordId != null &&
        widget.config.createFields.isNotEmpty &&
        updatePermission != null &&
        widget.membership.hasPermission(updatePermission);
    return SafeArea(
      child: DraggableScrollableSheet(
        expand: false,
        initialChildSize: .72,
        maxChildSize: .94,
        minChildSize: .45,
        builder: (_, controller) => ListView(
          controller: controller,
          padding: const EdgeInsets.fromLTRB(22, 4, 22, 28),
          children: [
            Row(
              children: [
                Container(
                  width: 48,
                  height: 48,
                  decoration: BoxDecoration(
                    color: widget.config.color.withValues(alpha: .13),
                    borderRadius: BorderRadius.circular(15),
                  ),
                  child: Icon(widget.config.icon, color: widget.config.color),
                ),
                const SizedBox(width: 13),
                Expanded(
                  child: Text(
                    recordTitle(widget.record, widget.config.title),
                    style: const TextStyle(
                      fontSize: 22,
                      fontWeight: FontWeight.w900,
                    ),
                  ),
                ),
              ],
            ),
            const SizedBox(height: 20),
            ...widget.record.entries
                .where(
                  (e) => !hiddenValue(e.value) && !isTechnicalIdentifier(e.key),
                )
                .map(
                  (entry) => Padding(
                    padding: const EdgeInsets.only(bottom: 13),
                    child: Row(
                      crossAxisAlignment: CrossAxisAlignment.start,
                      children: [
                        SizedBox(
                          width: 115,
                          child: Text(
                            prettyLabel(entry.key),
                            style: const TextStyle(
                              color: Colors.blueGrey,
                              fontWeight: FontWeight.w700,
                              fontSize: 12,
                            ),
                          ),
                        ),
                        Expanded(
                          child: Text(
                            prettyValue(entry.value),
                            style: const TextStyle(fontWeight: FontWeight.w700),
                          ),
                        ),
                      ],
                    ),
                  ),
                ),
            if (error != null)
              Padding(
                padding: const EdgeInsets.only(top: 8),
                child: Text(
                  error!,
                  style: const TextStyle(
                    color: Colors.red,
                    fontWeight: FontWeight.w700,
                  ),
                ),
              ),
            if (widget.config.path == 'sales' &&
                widget.record['status'] == 'COMPLETED' &&
                widget.recordId != null &&
                widget.membership.hasPermission('receipt.print'))
              OutlinedButton.icon(
                icon: const Icon(Icons.picture_as_pdf_outlined),
                label: const Text('Preview or print receipt'),
                onPressed: () => Navigator.push(
                  context,
                  MaterialPageRoute(
                    builder: (_) => PdfDocumentScreen(
                      api: ref.read(apiProvider),
                      path: '${widget.base}/${widget.recordId}/receipt/pdf',
                      title:
                          widget.record['invoiceNumber']?.toString() ??
                          'Receipt',
                    ),
                  ),
                ),
              ),
            if (canEdit)
              OutlinedButton.icon(
                onPressed: busy ? null : _edit,
                icon: const Icon(Icons.edit_outlined),
                label: const Text('Edit record'),
              ),
            if (actions.isNotEmpty) ...[
              const Divider(height: 32),
              Wrap(
                spacing: 10,
                runSpacing: 10,
                children: actions
                    .map(
                      (action) => FilledButton.icon(
                        style: FilledButton.styleFrom(
                          backgroundColor: action.destructive
                              ? Colors.red.shade50
                              : widget.config.color,
                          foregroundColor: action.destructive
                              ? Colors.red.shade800
                              : Colors.white,
                        ),
                        onPressed: busy ? null : () => _act(action),
                        icon: Icon(action.icon),
                        label: Text(action.label),
                      ),
                    )
                    .toList(),
              ),
            ],
          ],
        ),
      ),
    );
  }

  Future<void> _edit() async {
    final updated = await showModalBottomSheet<bool>(
      context: context,
      isScrollControlled: true,
      showDragHandle: true,
      builder: (_) => _CreateSheet(
        config: widget.config,
        base: '${widget.base}/${widget.recordId}',
        organizationId: widget.membership.organizationId,
        initialValues: widget.record,
        editing: true,
      ),
    );
    if (updated == true && mounted) Navigator.pop(context);
  }

  Future<void> _act(RecordAction action) async {
    if (action.destructive) {
      final ok = await showDialog<bool>(
        context: context,
        builder: (_) => AlertDialog(
          title: Text(action.label),
          content: const Text('This changes the record immediately. Continue?'),
          actions: [
            TextButton(
              onPressed: () => Navigator.pop(context, false),
              child: const Text('Keep it'),
            ),
            FilledButton(
              onPressed: () => Navigator.pop(context, true),
              child: const Text('Continue'),
            ),
          ],
        ),
      );
      if (ok != true) return;
    }
    setState(() {
      busy = true;
      error = null;
    });
    try {
      final suffix = action.suffix.isEmpty ? '' : '/${action.suffix}';
      final path = '${widget.base}/${widget.recordId}$suffix';
      if (action.method == 'PATCH') {
        await ref.read(apiProvider).patch<dynamic>(path, data: action.body);
      } else {
        await ref.read(apiProvider).post<dynamic>(path, data: action.body);
      }
      if (mounted) Navigator.pop(context);
    } catch (e) {
      if (mounted) {
        setState(() {
          busy = false;
          error = apiErrorMessage(e);
        });
      }
    }
  }
}

class _CreateSheet extends ConsumerStatefulWidget {
  const _CreateSheet({
    required this.config,
    required this.base,
    required this.organizationId,
    this.initialValues = const {},
    this.editing = false,
  });
  final ModuleConfig config;
  final String base;
  final String organizationId;
  final Map<String, dynamic> initialValues;
  final bool editing;
  @override
  ConsumerState<_CreateSheet> createState() => _CreateSheetState();
}

class _CreateSheetState extends ConsumerState<_CreateSheet> {
  var formKey = GlobalKey<FormState>();
  final values = <String, dynamic>{};
  final referenceOptions = <String, List<Map<String, dynamic>>>{};
  bool busy = false;
  bool loadingOptions = false;
  String? error;
  XFile? pickedImage;
  bool savedAny = false;
  String? success;
  String? selectedDescription;
  bool get canAddAnother =>
      !widget.editing && ['products', 'suppliers'].contains(widget.config.path);
  @override
  void initState() {
    super.initState();
    for (final field in widget.config.createFields) {
      if (widget.initialValues.containsKey(field.key)) {
        values[field.key] = widget.initialValues[field.key];
      }
    }
    for (final f in widget.config.createFields) {
      if (!values.containsKey(f.key) && f.initial != null) {
        values[f.key] = f.initial;
      }
    }
    Future.microtask(_loadReferenceOptions);
  }

  Future<void> _loadReferenceOptions() async {
    final fields = widget.config.createFields.where(
      (field) => field.kind == FieldKind.reference && field.sourcePath != null,
    );
    if (fields.isEmpty) return;
    setState(() => loadingOptions = true);
    try {
      for (final field in fields) {
        final response = await ref
            .read(apiProvider)
            .get<dynamic>(
              '/organizations/${widget.organizationId}/${field.sourcePath}',
            );
        dynamic rows = response;
        if (response is Map && response['items'] is List) {
          rows = response['items'];
        }
        referenceOptions[field.key] = rows is List
            ? rows
                  .whereType<Map>()
                  .map((row) => Map<String, dynamic>.from(row))
                  .toList(growable: false)
            : const [];
      }
    } catch (caught) {
      error = apiErrorMessage(caught);
    }
    if (mounted) setState(() => loadingOptions = false);
  }

  @override
  Widget build(BuildContext context) => SafeArea(
    child: Padding(
      padding: EdgeInsets.fromLTRB(
        22,
        4,
        22,
        MediaQuery.viewInsetsOf(context).bottom + 22,
      ),
      child: SingleChildScrollView(
        child: Form(
          key: formKey,
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.stretch,
            children: [
              Text(
                widget.editing
                    ? 'Edit ${widget.config.title.replaceAll(RegExp(r's$'), '')}'
                    : "New ${widget.config.title.replaceAll(RegExp(r's$'), '')}",
                style: const TextStyle(
                  fontSize: 24,
                  fontWeight: FontWeight.w900,
                ),
              ),
              const SizedBox(height: 18),
              ...widget.config.createFields.map(_field),
              if (loadingOptions)
                const Padding(
                  padding: EdgeInsets.only(bottom: 12),
                  child: LinearProgressIndicator(),
                ),
              if (error != null)
                Padding(
                  padding: const EdgeInsets.only(bottom: 12),
                  child: Text(
                    error!,
                    style: const TextStyle(
                      color: Colors.red,
                      fontWeight: FontWeight.w700,
                    ),
                  ),
                ),
              if (success != null)
                Padding(
                  padding: const EdgeInsets.only(bottom: 12),
                  child: Text(success!),
                ),
              FilledButton.icon(
                style: FilledButton.styleFrom(
                  backgroundColor: widget.config.color,
                  foregroundColor: Colors.white,
                  padding: const EdgeInsets.all(16),
                ),
                onPressed: busy ? null : () => _submit(),
                icon: busy
                    ? const SizedBox.square(
                        dimension: 18,
                        child: CircularProgressIndicator(strokeWidth: 2),
                      )
                    : const Icon(Icons.check_rounded),
                label: const Text('Save'),
              ),
              if (canAddAnother)
                OutlinedButton.icon(
                  onPressed: busy ? null : () => _submit(addAnother: true),
                  icon: const Icon(Icons.add),
                  label: const Text('Save & add another'),
                ),
              if (savedAny)
                TextButton(
                  onPressed: busy ? null : () => Navigator.pop(context, true),
                  child: const Text('Done'),
                ),
            ],
          ),
        ),
      ),
    ),
  );
  Widget _field(FormFieldSpec field) {
    final descriptions = switch (widget.config.path) {
      'categories' => [
        'Food and groceries',
        'Drinks and beverages',
        'Household and cleaning supplies',
        'Personal care and hygiene',
        'General merchandise',
      ],
      'brands' => [
        'Food and beverage brand',
        'Household and cleaning brand',
        'Personal care brand',
        'Store brand',
        'General merchandise brand',
      ],
      _ => <String>[],
    };
    if (!widget.editing &&
        field.key == 'description' &&
        descriptions.isNotEmpty) {
      return Padding(
        padding: const EdgeInsets.only(bottom: 12),
        child: Column(
          children: [
            DropdownButtonFormField<String>(
              initialValue: selectedDescription,
              isExpanded: true,
              decoration: const InputDecoration(labelText: 'Description'),
              items: ['', ...descriptions, 'Other (custom description)']
                  .map(
                    (item) => DropdownMenuItem(
                      value: item,
                      child: Text(
                        item.isEmpty ? 'No description' : item,
                        overflow: TextOverflow.ellipsis,
                      ),
                    ),
                  )
                  .toList(),
              onChanged: (value) => setState(() {
                selectedDescription = value;
                values.remove('description');
                if (value != null && descriptions.contains(value)) {
                  values['description'] = value;
                }
              }),
            ),
            if (selectedDescription == 'Other (custom description)')
              TextFormField(
                maxLength: 500,
                decoration: const InputDecoration(
                  labelText: 'Custom description',
                ),
                validator: (v) => v == null || v.trim().isEmpty
                    ? 'Enter a description'
                    : null,
                onSaved: (v) => values['description'] = v!.trim(),
              ),
          ],
        ),
      );
    }
    if (field.kind == FieldKind.image) {
      final existing = values[field.key]?.toString();
      return Padding(
        padding: const EdgeInsets.only(bottom: 16),
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            Text(
              field.label,
              style: const TextStyle(fontWeight: FontWeight.w800),
            ),
            const SizedBox(height: 8),
            Container(
              height: 170,
              width: double.infinity,
              clipBehavior: Clip.antiAlias,
              decoration: BoxDecoration(
                color: const Color(0xFFF1F7F5),
                borderRadius: BorderRadius.circular(18),
                border: Border.all(color: const Color(0xFFD8E7E1)),
              ),
              child: pickedImage != null
                  ? Image.file(File(pickedImage!.path), fit: BoxFit.cover)
                  : existing != null && existing.isNotEmpty
                  ? Image.network(
                      existing,
                      fit: BoxFit.cover,
                      errorBuilder: (_, _, _) => const _ImagePlaceholder(),
                    )
                  : const _ImagePlaceholder(),
            ),
            const SizedBox(height: 8),
            Row(
              children: [
                Expanded(
                  child: OutlinedButton.icon(
                    onPressed: busy
                        ? null
                        : () => _pickImage(ImageSource.gallery),
                    icon: const Icon(Icons.photo_library_outlined),
                    label: Text(
                      existing == null && pickedImage == null
                          ? 'Choose photo'
                          : 'Replace',
                    ),
                  ),
                ),
                const SizedBox(width: 8),
                Expanded(
                  child: OutlinedButton.icon(
                    onPressed: busy
                        ? null
                        : () => _pickImage(ImageSource.camera),
                    icon: const Icon(Icons.photo_camera_outlined),
                    label: const Text('Camera'),
                  ),
                ),
              ],
            ),
            const SizedBox(height: 5),
            const Text(
              'JPEG, PNG or WebP up to 5 MB. The server optimizes it for fast POS tiles.',
              style: TextStyle(fontSize: 11, color: Colors.blueGrey),
            ),
          ],
        ),
      );
    }
    if (field.kind == FieldKind.toggle) {
      return SwitchListTile(
        contentPadding: EdgeInsets.zero,
        title: Text(
          field.label,
          style: const TextStyle(fontWeight: FontWeight.w700),
        ),
        value: values[field.key] as bool? ?? false,
        onChanged: (v) => setState(() => values[field.key] = v),
      );
    }
    if (field.kind == FieldKind.choice) {
      return Padding(
        padding: const EdgeInsets.only(bottom: 12),
        child: DropdownButtonFormField<String>(
          initialValue: values[field.key] as String?,
          decoration: InputDecoration(labelText: field.label),
          items: field.options
              .map(
                (v) => DropdownMenuItem(value: v, child: Text(v.toUpperCase())),
              )
              .toList(),
          onChanged: (v) => values[field.key] = v,
        ),
      );
    }
    if (field.kind == FieldKind.reference) {
      final options = referenceOptions[field.key] ?? const [];
      return Padding(
        padding: const EdgeInsets.only(bottom: 12),
        child: DropdownButtonFormField<String>(
          key: ValueKey('${field.key}:${options.length}'),
          initialValue:
              options.any(
                (row) =>
                    pathValue(row, field.optionValueKey)?.toString() ==
                    values[field.key]?.toString(),
              )
              ? values[field.key]?.toString()
              : null,
          isExpanded: true,
          decoration: InputDecoration(labelText: field.label),
          items: [
            if (field.nullable)
              const DropdownMenuItem<String>(
                value: '',
                child: Text('None / all branches'),
              ),
            ...options.map(
              (row) => DropdownMenuItem<String>(
                value: pathValue(row, field.optionValueKey)?.toString(),
                child: Text(
                  field.optionLabelKeys
                      .where(
                        (key) =>
                            pathValue(row, key) != null &&
                            pathValue(row, key).toString().isNotEmpty,
                      )
                      .map((key) => pathValue(row, key).toString())
                      .join(' · '),
                  overflow: TextOverflow.ellipsis,
                ),
              ),
            ),
          ],
          validator: (value) =>
              field.required && (value == null || value.isEmpty)
              ? '${field.label} is required'
              : null,
          onChanged: (value) {
            values[field.key] = value == null || value.isEmpty ? null : value;
          },
        ),
      );
    }
    return Padding(
      padding: const EdgeInsets.only(bottom: 12),
      child: TextFormField(
        decoration: InputDecoration(labelText: field.label),
        keyboardType: field.kind == FieldKind.email
            ? TextInputType.emailAddress
            : field.kind == FieldKind.phone
            ? TextInputType.phone
            : field.kind == FieldKind.money
            ? const TextInputType.numberWithOptions(decimal: true)
            : field.kind == FieldKind.number
            ? const TextInputType.numberWithOptions(decimal: true)
            : TextInputType.text,
        initialValue: _initialText(field),
        validator: (v) => field.required && (v == null || v.trim().isEmpty)
            ? '${field.label} is required'
            : null,
        onSaved: (v) {
          final text = v?.trim() ?? '';
          if (text.isNotEmpty) {
            values[field.key] = field.kind == FieldKind.money
                ? (double.parse(text) * 100).round()
                : field.kind == FieldKind.number
                ? double.parse(text)
                : text;
          }
        },
      ),
    );
  }

  Future<void> _pickImage(ImageSource source) async {
    try {
      final image = await ImagePicker().pickImage(
        source: source,
        maxWidth: 1600,
        maxHeight: 1600,
        imageQuality: 88,
        requestFullMetadata: false,
      );
      if (image != null && mounted) setState(() => pickedImage = image);
    } catch (caught) {
      if (mounted) {
        setState(
          () => error = 'Unable to open images: ${apiErrorMessage(caught)}',
        );
      }
    }
  }

  String? _initialText(FormFieldSpec field) {
    final value = values[field.key];
    if (field.kind == FieldKind.money && value is num) {
      return (value / 100).toStringAsFixed(2);
    }
    if (value != null) return value.toString();
    if (field.kind == FieldKind.date) {
      return DateTime.now().toIso8601String().split('T').first;
    }
    return null;
  }

  Future<void> _submit({bool addAnother = false}) async {
    if (!formKey.currentState!.validate()) return;
    formKey.currentState!.save();
    setState(() {
      busy = true;
      error = null;
      success = null;
    });
    try {
      final payload = Map<String, dynamic>.from(values);
      if (pickedImage != null) {
        final upload = await ref
            .read(apiProvider)
            .uploadImage(
              '/organizations/${widget.organizationId}/product-images',
              filePath: pickedImage!.path,
              filename: pickedImage!.name,
            );
        payload['imageUrl'] = upload['imageUrl'];
      }
      final primaryBranchId = payload.remove('primaryBranchId') as String?;
      if (widget.editing) {
        await ref.read(apiProvider).patch<dynamic>(widget.base, data: payload);
      } else {
        final created = await ref
            .read(apiProvider)
            .post<dynamic>(widget.base, data: payload);
        if (widget.config.path == 'staff' &&
            primaryBranchId != null &&
            created is Map &&
            created['id'] != null) {
          await ref
              .read(apiProvider)
              .post<dynamic>(
                '${widget.base}/${created['id']}/branches',
                data: {
                  'branchId': primaryBranchId,
                  'isPrimary': true,
                  'isActive': true,
                },
              );
        }
      }
      if (!mounted) return;
      if (!addAnother) {
        Navigator.pop(context, true);
      } else {
        setState(() {
          busy = false;
          savedAny = true;
          success = 'Saved. Add another record below.';
          formKey = GlobalKey<FormState>();
          values.clear();
          for (final field in widget.config.createFields) {
            if (field.initial != null) values[field.key] = field.initial;
          }
          pickedImage = null;
        });
      }
    } catch (e) {
      if (mounted) {
        setState(() {
          busy = false;
          error = apiErrorMessage(e);
        });
      }
    }
  }
}

class _ImagePlaceholder extends StatelessWidget {
  const _ImagePlaceholder();
  @override
  Widget build(BuildContext context) => const Center(
    child: Column(
      mainAxisSize: MainAxisSize.min,
      children: [
        Icon(
          Icons.add_photo_alternate_outlined,
          size: 42,
          color: Color(0xFF6C8780),
        ),
        SizedBox(height: 7),
        Text(
          'Add a clear product photo',
          style: TextStyle(color: Colors.blueGrey, fontWeight: FontWeight.w700),
        ),
      ],
    ),
  );
}

String recordTitle(Map<String, dynamic> row, String fallback) =>
    (row['name'] ??
            row['displayName'] ??
            (row['user'] is Map ? row['user']['name'] : null) ??
            row['saleNumber'] ??
            row['purchaseNumber'] ??
            row['customerName'] ??
            row['code'] ??
            fallback)
        .toString();
bool hiddenValue(dynamic value) => value == null;
bool isTechnicalIdentifier(String key) =>
    key == 'id' ||
    key == 'organizationId' ||
    key == 'createdBy' ||
    key == 'updatedBy' ||
    key.endsWith('Id') ||
    key.endsWith('Ids');
String prettyLabel(String value) => value
    .replaceAllMapped(RegExp(r'([A-Z])'), (m) => ' ${m.group(1)}')
    .replaceAll('_', ' ')
    .trim()
    .split(' ')
    .map((v) => v.isEmpty ? v : '${v[0].toUpperCase()}${v.substring(1)}')
    .join(' ');
String prettyValue(dynamic value) {
  if (value is bool) return value ? 'Yes' : 'No';
  if (value is Map) {
    final label = value['name'] ?? value['displayName'] ?? value['code'];
    if (label != null) return label.toString();
    return value.entries
        .where((entry) => !isTechnicalIdentifier(entry.key.toString()))
        .map(
          (entry) =>
              '${prettyLabel(entry.key.toString())}: ${prettyValue(entry.value)}',
        )
        .join(' · ');
  }
  if (value is List) {
    if (value.isEmpty) return 'None';
    return value.map(prettyValue).join(', ');
  }
  if (value is String && value.contains('T')) {
    final parsed = DateTime.tryParse(value);
    if (parsed != null) return '${parsed.toLocal()}'.split('.').first;
  }
  return value.toString().replaceAll('_', ' ');
}

dynamic pathValue(Map<String, dynamic> row, String path) {
  dynamic value = row;
  for (final segment in path.split('.')) {
    if (value is! Map) return null;
    value = value[segment];
  }
  return value;
}

class _Message extends StatelessWidget {
  const _Message({
    required this.icon,
    required this.title,
    required this.copy,
    required this.onRetry,
  });
  final IconData icon;
  final String title;
  final String copy;
  final VoidCallback? onRetry;
  @override
  Widget build(BuildContext context) => Center(
    child: SingleChildScrollView(
      physics: const AlwaysScrollableScrollPhysics(),
      child: Padding(
        padding: const EdgeInsets.all(30),
        child: Column(
          mainAxisSize: MainAxisSize.min,
          children: [
            Icon(icon, size: 52, color: Colors.blueGrey.shade300),
            const SizedBox(height: 16),
            Text(
              title,
              style: const TextStyle(fontSize: 20, fontWeight: FontWeight.w900),
            ),
            const SizedBox(height: 8),
            Text(
              copy,
              textAlign: TextAlign.center,
              style: const TextStyle(color: Colors.blueGrey),
            ),
            if (onRetry != null)
              Padding(
                padding: const EdgeInsets.only(top: 18),
                child: ElevatedButton(
                  onPressed: onRetry,
                  child: const Text('Try again'),
                ),
              ),
          ],
        ),
      ),
    ),
  );
}
