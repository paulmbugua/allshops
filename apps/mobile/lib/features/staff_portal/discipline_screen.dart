import 'package:dio/dio.dart';
import 'package:file_picker/file_picker.dart';
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:intl/intl.dart';

import '../../app.dart';
import '../../core/api_client.dart';
import '../modules/print_centre.dart';

const _notices = {
  'SHOW_CAUSE': 'Notice to show cause',
  'WARNING': 'Written warning',
  'PIP': 'Performance improvement plan',
  'HEARING': 'Hearing invitation',
  'REVIEW': 'PIP review',
  'OUTCOME': 'Case outcome',
};
const _labels = {
  ..._notices,
  'RESPONSE': 'Employee response',
  'ACKNOWLEDGED': 'Receipt acknowledged',
  'APPEAL': 'Employee appeal',
};
const _status = {
  'OPEN': 'Open',
  'ESCALATED': 'With HR',
  'CLOSED': 'Closed',
  'APPEALED': 'Under appeal',
};

String _nairobi(String iso) => DateFormat.yMMMd(
  'en',
).add_Hm().format(DateTime.parse(iso).toUtc().add(const Duration(hours: 3)));

class DisciplineScreen extends ConsumerStatefulWidget {
  const DisciplineScreen({super.key, required this.organizationId});
  final String organizationId;

  @override
  ConsumerState<DisciplineScreen> createState() => _DisciplineScreenState();
}

class _DisciplineScreenState extends ConsumerState<DisciplineScreen> {
  late Future<List<dynamic>> records;
  String get path => '/organizations/${widget.organizationId}/discipline/my';

  @override
  void initState() {
    super.initState();
    records = ref.read(apiProvider).get(path);
  }

  void reload() => setState(() => records = ref.read(apiProvider).get(path));

  @override
  Widget build(BuildContext context) => Scaffold(
    appBar: AppBar(
      title: const Text('Disciplinary cases and PIPs'),
      actions: [
        IconButton(
          tooltip: 'Refresh cases',
          onPressed: reload,
          icon: const Icon(Icons.refresh),
        ),
      ],
    ),
    body: FutureBuilder<List<dynamic>>(
      future: records,
      builder: (context, snapshot) {
        if (snapshot.connectionState != ConnectionState.done) {
          return const Center(child: CircularProgressIndicator());
        }
        if (snapshot.hasError) {
          return Center(child: Text(apiErrorMessage(snapshot.error!)));
        }
        final rows = snapshot.data ?? [];
        if (rows.isEmpty) {
          return const Center(child: Text('You have no cases.'));
        }
        return ListView(
          padding: const EdgeInsets.all(16),
          children: [
            for (final row in rows)
              Card(
                child: ListTile(
                  title: Text(row['title'] as String),
                  subtitle: Text(
                    '${_notices[row['kind']]} · ${_status[row['status']]}',
                  ),
                  trailing: const Icon(Icons.chevron_right),
                  onTap: () async {
                    await Navigator.push<void>(
                      context,
                      MaterialPageRoute(
                        builder: (_) => _CaseScreen(path: '$path/${row['id']}'),
                      ),
                    );
                    if (mounted) reload();
                  },
                ),
              ),
          ],
        );
      },
    ),
  );
}

class _CaseScreen extends ConsumerStatefulWidget {
  const _CaseScreen({required this.path});
  final String path;

  @override
  ConsumerState<_CaseScreen> createState() => _CaseScreenState();
}

class _CaseScreenState extends ConsumerState<_CaseScreen> {
  final reply = TextEditingController();
  late Future<Map<String, dynamic>> record;
  PlatformFile? attachment;
  bool busy = false;
  String? error;
  String? success;

  @override
  void initState() {
    super.initState();
    record = ref.read(apiProvider).get(widget.path);
  }

  @override
  void dispose() {
    reply.dispose();
    super.dispose();
  }

  Future<void> choosePdf() async {
    try {
      final selection = await FilePicker.platform.pickFiles(
        type: FileType.custom,
        allowedExtensions: ['pdf'],
      );
      final file = selection?.files.single;
      if (file == null) return;
      final size = file.size;
      if (!mounted) return;
      if (size == 0 || size > 3 * 1024 * 1024) {
        setState(() => error = 'Choose a readable PDF of up to 3 MB.');
        return;
      }
      setState(() {
        attachment = file;
        error = null;
      });
    } on Object {
      if (mounted) setState(() => error = 'Unable to open that PDF.');
    }
  }

  Future<void> submit(String action) async {
    final note = action == 'ACKNOWLEDGED' ? '' : reply.text.trim();
    final file = action == 'ACKNOWLEDGED' ? null : attachment;
    if (action != 'ACKNOWLEDGED' && note.length < 2 && file == null) {
      setState(() => error = 'Enter a response or attach a PDF.');
      return;
    }
    setState(() {
      busy = true;
      error = null;
      success = null;
    });
    final api = ref.read(apiProvider);
    try {
      final fields = <String, dynamic>{
        'action': action,
        if (note.isNotEmpty) 'text': note,
      };
      Object payload = fields;
      if (file != null) {
        final length = await file.xFile.length();
        if (length == 0 || length > 3 * 1024 * 1024) {
          throw ApiFailure('Choose a readable PDF of up to 3 MB.');
        }
        final bytes = await file.xFile.readAsBytes();
        fields['file'] = MultipartFile.fromBytes(
          bytes,
          filename: 'employee-response.pdf',
          contentType: DioMediaType.parse('application/pdf'),
        );
        payload = FormData.fromMap(fields);
      }
      await api.post<Map<String, dynamic>>(
        '${widget.path}/respond',
        data: payload,
      );
      if (!mounted) return;
      setState(() {
        if (action != 'ACKNOWLEDGED') {
          reply.clear();
          attachment = null;
        }
        success = 'Saved to the case history.';
        record = api.get(widget.path);
      });
    } on Object catch (cause) {
      if (mounted) setState(() => error = apiErrorMessage(cause));
    } finally {
      if (mounted) setState(() => busy = false);
    }
  }

  void document(String entryId, String filename, String title) {
    final api = ref.read(apiProvider);
    Navigator.push<void>(
      context,
      MaterialPageRoute(
        builder: (_) => PdfDocumentScreen(
          api: api,
          path: '${widget.path}/entries/$entryId/$filename',
          title: title,
        ),
      ),
    );
  }

  @override
  Widget build(BuildContext context) => Scaffold(
    appBar: AppBar(title: const Text('Private case')),
    body: FutureBuilder<Map<String, dynamic>>(
      future: record,
      builder: (context, snapshot) {
        final data = snapshot.data;
        if (data == null) {
          return Center(
            child: snapshot.hasError
                ? Text(apiErrorMessage(snapshot.error!))
                : const CircularProgressIndicator(),
          );
        }
        final entries = data['entries'] as List<dynamic>;
        final closed = data['status'] == 'CLOSED';
        final canRespond =
            !closed || !entries.any((entry) => entry['kind'] == 'APPEAL');
        final colors = Theme.of(context).colorScheme;
        return ListView(
          padding: const EdgeInsets.all(16),
          children: [
            Text(
              data['title'] as String,
              style: Theme.of(context).textTheme.headlineSmall,
            ),
            Text('${_notices[data['kind']]} · ${_status[data['status']]}'),
            Text(
              'Respond by ${_nairobi(data['responseBy'] as String)} (Nairobi)',
            ),
            const Divider(),
            for (final entry in entries)
              Card(
                child: Padding(
                  padding: const EdgeInsets.all(12),
                  child: Column(
                    crossAxisAlignment: CrossAxisAlignment.start,
                    children: [
                      Text(
                        _labels[entry['kind']] ?? 'Case update',
                        style: Theme.of(context).textTheme.titleMedium,
                      ),
                      Text(_nairobi(entry['createdAt'] as String)),
                      const SizedBox(height: 8),
                      SelectableText(entry['text'] as String),
                      if (_notices.containsKey(entry['kind']))
                        TextButton.icon(
                          icon: const Icon(Icons.picture_as_pdf_outlined),
                          label: const Text('Open printable PDF'),
                          onPressed: () => document(
                            entry['id'] as String,
                            'notice.pdf',
                            _notices[entry['kind']]!,
                          ),
                        ),
                      if (entry['fileName'] != null)
                        TextButton.icon(
                          icon: const Icon(Icons.attachment),
                          label: const Text('Open attached PDF'),
                          onPressed: () => document(
                            entry['id'] as String,
                            'attachment.pdf',
                            'Employee response',
                          ),
                        ),
                    ],
                  ),
                ),
              ),
            if (error != null)
              Text(error!, style: TextStyle(color: colors.error)),
            if (success != null) Text(success!),
            if (!closed &&
                !entries.any((entry) => entry['kind'] == 'ACKNOWLEDGED'))
              OutlinedButton(
                onPressed: busy ? null : () => submit('ACKNOWLEDGED'),
                child: const Text('Acknowledge receipt'),
              ),
            if (canRespond) ...[
              const SizedBox(height: 16),
              TextField(
                controller: reply,
                minLines: 3,
                maxLines: 6,
                maxLength: 6000,
                enabled: !busy,
                decoration: InputDecoration(
                  labelText: closed ? 'Reason for appeal' : 'Your response',
                ),
              ),
              if (attachment != null)
                ListTile(
                  title: Text(attachment!.name),
                  trailing: IconButton(
                    tooltip: 'Remove PDF',
                    onPressed: busy
                        ? null
                        : () => setState(() => attachment = null),
                    icon: const Icon(Icons.close),
                  ),
                )
              else
                OutlinedButton.icon(
                  onPressed: busy ? null : choosePdf,
                  icon: const Icon(Icons.attach_file),
                  label: const Text('Attach signed PDF (up to 3 MB)'),
                ),
              FilledButton(
                onPressed: busy
                    ? null
                    : () => submit(closed ? 'APPEAL' : 'RESPONSE'),
                child: Text(
                  busy
                      ? 'Saving…'
                      : closed
                      ? 'Submit appeal'
                      : 'Submit response',
                ),
              ),
            ],
          ],
        );
      },
    ),
  );
}
