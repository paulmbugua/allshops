import 'dart:typed_data';

import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:intl/intl.dart';
import 'package:printing/printing.dart';

import '../../app.dart';
import '../../core/api_client.dart';
import '../../core/models.dart';

bool canOpenPrintCentre(Membership membership) =>
    membership.hasPermission('organization.read') &&
    [
      'sale.read',
      'shift.read',
      'report.export',
      'purchase.read',
    ].any(membership.hasPermission);

class PdfDocumentScreen extends StatelessWidget {
  const PdfDocumentScreen.generated({
    super.key,
    required this.document,
    required this.title,
  });

  PdfDocumentScreen({
    super.key,
    required ApiClient api,
    required String path,
    required this.title,
    Map<String, dynamic>? query,
  }) : document = api.getPdf(path, query: query);

  final String title;
  final Future<Uint8List> document;

  @override
  Widget build(BuildContext context) => Scaffold(
    appBar: AppBar(title: Text(title)),
    body: FutureBuilder<Uint8List>(
      future: document,
      builder: (context, snapshot) {
        if (snapshot.hasError) {
          return Center(
            child: Padding(
              padding: const EdgeInsets.all(20),
              child: Text(apiErrorMessage(snapshot.error!)),
            ),
          );
        }
        if (!snapshot.hasData) {
          return const Center(child: CircularProgressIndicator());
        }
        return PdfPreview(
          build: (_) async => snapshot.data!,
          pdfFileName:
              '${title.replaceAll(RegExp(r'[^a-zA-Z0-9_-]'), '-')}.pdf',
          canChangeOrientation: false,
          canChangePageFormat: false,
          canDebug: false,
        );
      },
    ),
  );
}

class PrintCentreScreen extends ConsumerStatefulWidget {
  const PrintCentreScreen({super.key, required this.membership});
  final Membership membership;

  @override
  ConsumerState<PrintCentreScreen> createState() => _PrintCentreScreenState();
}

class _PrintCentreScreenState extends ConsumerState<PrintCentreScreen> {
  List<Map<String, dynamic>>? reports;
  List<Map<String, dynamic>> branches = [];
  String? selected, branch, error;
  DateTime? from, to;
  String get base => '/organizations/${widget.membership.organizationId}';

  @override
  void initState() {
    super.initState();
    load();
  }

  Future<void> load() async {
    setState(() {
      reports = null;
      error = null;
    });
    final api = ref.read(apiProvider);
    try {
      final results = await Future.wait([
        api.get<List<dynamic>>('$base/reports/print-catalogue'),
        api
            .get<List<dynamic>>('$base/branches')
            .catchError((Object _) => <dynamic>[]),
      ]);
      if (!mounted) return;
      setState(() {
        reports = results.first.cast<Map<String, dynamic>>();
        branches = results.last
            .cast<Map<String, dynamic>>()
            .where((row) => row['isActive'] != false)
            .toList();
        selected = reports!.isEmpty ? null : reports!.first['id'] as String;
      });
    } catch (cause) {
      if (mounted) setState(() => error = apiErrorMessage(cause));
    }
  }

  Future<void> chooseDate(bool start) async {
    final today = DateTime.now().toUtc().add(const Duration(hours: 3));
    final date = await showDatePicker(
      context: context,
      firstDate: DateTime(2000),
      lastDate: DateTime(today.year, today.month, today.day),
      initialDate: (start ? from : to) ?? today,
    );
    if (!mounted || date == null) return;
    setState(() {
      if (start) {
        from = date;
      } else {
        to = date;
      }
    });
  }

  @override
  Widget build(BuildContext context) {
    final options = reports;
    final report = options?.where((row) => row['id'] == selected).firstOrNull;
    final snapshot = report?['snapshot'] == true;
    final invalid =
        !snapshot && from != null && to != null && from!.isAfter(to!);
    final dateFormat = DateFormat('yyyy-MM-dd');
    return Scaffold(
      appBar: AppBar(title: const Text('Print Centre')),
      body: ListView(
        padding: const EdgeInsets.all(18),
        children: [
          if (error != null) ...[
            Text(error!),
            OutlinedButton(onPressed: load, child: const Text('Retry')),
          ] else if (options == null)
            const Center(child: CircularProgressIndicator())
          else if (options.isEmpty)
            const Text(
              'No printable reports are available for your role and plan.',
            )
          else ...[
            DropdownButtonFormField<String>(
              initialValue: selected,
              isExpanded: true,
              decoration: const InputDecoration(labelText: 'Report'),
              items: options
                  .map(
                    (row) => DropdownMenuItem(
                      value: row['id'] as String,
                      child: Text(
                        row['title'].toString(),
                        overflow: TextOverflow.ellipsis,
                      ),
                    ),
                  )
                  .toList(),
              onChanged: (value) => setState(() => selected = value),
            ),
            const SizedBox(height: 8),
            Text(report?['description']?.toString() ?? ''),
            if (branches.length > 1 && widget.membership.branchId == null) ...[
              const SizedBox(height: 16),
              DropdownButtonFormField<String>(
                initialValue: branch ?? '',
                isExpanded: true,
                decoration: const InputDecoration(labelText: 'Branch'),
                items: [
                  const DropdownMenuItem(
                    value: '',
                    child: Text('All accessible branches'),
                  ),
                  ...branches.map(
                    (row) => DropdownMenuItem(
                      value: row['id'] as String,
                      child: Text(row['name'].toString()),
                    ),
                  ),
                ],
                onChanged: (value) =>
                    setState(() => branch = value == '' ? null : value),
              ),
            ],
            if (!snapshot) ...[
              const SizedBox(height: 12),
              Wrap(
                spacing: 8,
                children: [
                  OutlinedButton(
                    onPressed: () => chooseDate(true),
                    child: Text(
                      from == null ? 'From date' : dateFormat.format(from!),
                    ),
                  ),
                  OutlinedButton(
                    onPressed: () => chooseDate(false),
                    child: Text(
                      to == null ? 'To date' : dateFormat.format(to!),
                    ),
                  ),
                  if (from != null || to != null)
                    TextButton(
                      onPressed: () => setState(() {
                        from = null;
                        to = null;
                      }),
                      child: const Text('Clear dates'),
                    ),
                ],
              ),
              Text(
                invalid
                    ? 'The end date must be on or after the start date.'
                    : 'Default range is the last 30 days. Dates use Nairobi time.',
              ),
            ],
            const SizedBox(height: 16),
            FilledButton.icon(
              icon: const Icon(Icons.picture_as_pdf_outlined),
              label: const Text('Preview, save or print'),
              onPressed: invalid || report == null
                  ? null
                  : () {
                      final api = ref.read(apiProvider);
                      Navigator.push(
                        context,
                        MaterialPageRoute(
                          builder: (_) => PdfDocumentScreen(
                            api: api,
                            path: '$base/reports/print/$selected',
                            title: report['title'].toString(),
                            query: {
                              if (branch != null) 'branchId': branch,
                              if (!snapshot && from != null)
                                'dateFrom': dateFormat.format(from!),
                              if (!snapshot && to != null)
                                'dateTo': dateFormat.format(to!),
                            },
                          ),
                        ),
                      );
                    },
            ),
          ],
        ],
      ),
    );
  }
}
