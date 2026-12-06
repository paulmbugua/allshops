import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:intl/intl.dart';

import '../../app.dart';
import '../../core/api_client.dart';
import '../modules/print_centre.dart';

class HrDocumentsScreen extends ConsumerStatefulWidget {
  const HrDocumentsScreen({super.key, required this.organizationId});
  final String organizationId;

  @override
  ConsumerState<HrDocumentsScreen> createState() => _HrDocumentsState();
}

class _HrDocumentsState extends ConsumerState<HrDocumentsScreen> {
  late Future<List<dynamic>> certificates;
  DateTime selected = DateTime.now().toUtc().add(const Duration(hours: 3));
  String get root => '/organizations/${widget.organizationId}';
  ApiClient get api => ref.read(apiProvider);

  @override
  void initState() {
    super.initState();
    certificates = api.get('$root/hr-cases/my-documents');
  }

  Future<void> chooseMonth() async {
    final now = DateTime.now().toUtc().add(const Duration(hours: 3));
    final choice = await showDatePicker(
      context: context,
      firstDate: DateTime(2020),
      lastDate: DateTime(now.year, now.month, now.day),
      initialDate: DateTime(selected.year, selected.month, selected.day),
      helpText: 'Choose any day in the reporting month',
    );
    if (choice != null && mounted) setState(() => selected = choice);
  }

  void open(String path, String title, {Map<String, dynamic>? query}) {
    final client = api;
    Navigator.of(context).push<void>(
      MaterialPageRoute(
        builder: (_) => PdfDocumentScreen(
          api: client,
          path: path,
          title: title,
          query: query,
        ),
      ),
    );
  }

  @override
  Widget build(BuildContext context) => Scaffold(
    appBar: AppBar(title: const Text('My HR documents')),
    body: ListView(
      padding: const EdgeInsets.all(16),
      children: [
        Text(
          'Attendance and overtime',
          style: Theme.of(context).textTheme.titleLarge,
        ),
        ListTile(
          leading: const Icon(Icons.calendar_month),
          title: Text(DateFormat.yMMMM().format(selected)),
          subtitle: const Text('Report month'),
          onTap: chooseMonth,
        ),
        FilledButton.icon(
          onPressed: () => open(
            '$root/my-timekeeping/register.pdf',
            'My attendance',
            query: {'month': DateFormat('yyyy-MM').format(selected)},
          ),
          icon: const Icon(Icons.picture_as_pdf_outlined),
          label: const Text('Open attendance PDF'),
        ),
        const SizedBox(height: 24),
        Text(
          'Certificates of service',
          style: Theme.of(context).textTheme.titleLarge,
        ),
        FutureBuilder<List<dynamic>>(
          future: certificates,
          builder: (context, snapshot) {
            if (snapshot.connectionState != ConnectionState.done) {
              return const Center(child: CircularProgressIndicator());
            }
            if (snapshot.hasError) {
              return Text(apiErrorMessage(snapshot.error!));
            }
            final records = snapshot.data ?? [];
            if (records.isEmpty) {
              return const Text('No certificate has been issued.');
            }
            return Column(
              children: [
                for (final row in records)
                  ListTile(
                    title: const Text('Certificate of service'),
                    subtitle: Text('Employment ended ${row['effectiveOn']}'),
                    trailing: const Icon(Icons.picture_as_pdf_outlined),
                    onTap: () => open(
                      '$root/hr-cases/my-documents/${row['id']}/certificate.pdf',
                      'Certificate of service',
                    ),
                  ),
              ],
            );
          },
        ),
      ],
    ),
  );
}
