import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:intl/intl.dart';

import '../../app.dart';
import '../../core/api_client.dart';
import 'discipline_screen.dart';
import 'hr_documents_screen.dart';

const _leave = {
  'ANNUAL': 'Annual leave',
  'SICK': 'Sick leave',
  'MATERNITY': 'Maternity leave',
  'PATERNITY': 'Paternity leave',
  'PRE_ADOPTIVE': 'Pre-adoptive leave',
  'COMPASSIONATE': 'Compassionate leave',
  'STUDY': 'Study leave',
  'UNPAID': 'Unpaid leave',
  'TIME_OFF_IN_LIEU': 'Time off in lieu',
  'OTHER_LEAVE': 'Other leave',
};
const _kinds = {
  ..._leave,
  'PAYROLL_QUERY': 'Payroll query',
  'SALARY_ADVANCE': 'Salary advance',
  'EXPENSE_CLAIM': 'Expense reimbursement',
  'OVERTIME': 'Overtime',
  'SHIFT_CHANGE': 'Shift change',
  'ATTENDANCE_CORRECTION': 'Attendance correction',
  'EMPLOYMENT_LETTER': 'Employment letter',
  'TAX_DOCUMENT': 'P9 or tax document',
  'PERSONAL_DETAILS': 'Update personal details',
  'BENEFITS': 'Benefits or pension',
  'TRAINING': 'Training request',
  'EQUIPMENT': 'Work equipment or access',
  'WORKPLACE_INJURY': 'Workplace injury or incident',
  'EXIT_CLEARANCE': 'Exit clearance',
  'CONFIDENTIAL_HR': 'Confidential HR concern',
  'OTHER_SERVICE': 'Other employee service',
};
const _statuses = {
  'SUBMITTED': 'Submitted',
  'NEEDS_INFO': 'Awaiting information',
  'APPROVED': 'Approved',
  'DECLINED': 'Declined',
  'FULFILLED': 'Fulfilled',
  'CANCELLED': 'Cancelled',
  'WITHDRAWN': 'Withdrawn',
  'CANCELLATION_REQUESTED': 'Cancellation requested',
};
final _isoDate = DateFormat('yyyy-MM-dd');
DateTime _nairobiToday() {
  final time = DateTime.now().toUtc().add(const Duration(hours: 3));
  return DateTime(time.year, time.month, time.day);
}

class EmployeeServicesScreen extends ConsumerStatefulWidget {
  const EmployeeServicesScreen({super.key, required this.organizationId});
  final String organizationId;
  @override
  ConsumerState<EmployeeServicesScreen> createState() =>
      _EmployeeServicesState();
}

class _EmployeeServicesState extends ConsumerState<EmployeeServicesScreen> {
  late Future<Map<String, dynamic>> requests;
  String get path =>
      '/organizations/${widget.organizationId}/employee-requests/my';
  ApiClient get api => ref.read(apiProvider);

  @override
  void initState() {
    super.initState();
    requests = api.get<Map<String, dynamic>>(path);
  }

  void refresh() =>
      setState(() => requests = api.get<Map<String, dynamic>>(path));

  @override
  Widget build(BuildContext context) => Scaffold(
    appBar: AppBar(
      title: const Text('Employee services'),
      actions: [
        IconButton(
          onPressed: refresh,
          icon: const Icon(Icons.refresh),
          tooltip: 'Refresh requests',
        ),
      ],
    ),
    body: FutureBuilder<Map<String, dynamic>>(
      future: requests,
      builder: (context, snapshot) {
        if (snapshot.connectionState != ConnectionState.done) {
          return const Center(child: CircularProgressIndicator());
        }
        if (snapshot.hasError) {
          return Center(child: Text(apiErrorMessage(snapshot.error!)));
        }
        final data = snapshot.data!;
        final balance = data['balance'] as Map?;
        final items = data['items'] as List;
        return ListView(
          padding: const EdgeInsets.all(16),
          children: [
            Card(
              child: ListTile(
                leading: const Icon(Icons.description_outlined),
                title: const Text('My HR documents'),
                subtitle: const Text(
                  'Attendance, overtime and certificates of service',
                ),
                onTap: () => Navigator.push<void>(
                  context,
                  MaterialPageRoute(
                    builder: (_) => HrDocumentsScreen(
                      organizationId: widget.organizationId,
                    ),
                  ),
                ),
              ),
            ),
            Card(
              child: ListTile(
                leading: const Icon(Icons.lock_outline),
                title: const Text('Disciplinary cases and PIPs'),
                subtitle: const Text('Private notices, responses and outcomes'),
                trailing: const Icon(Icons.chevron_right),
                onTap: () => Navigator.push<void>(
                  context,
                  MaterialPageRoute(
                    builder: (_) =>
                        DisciplineScreen(organizationId: widget.organizationId),
                  ),
                ),
              ),
            ),
            if (balance != null)
              Card(
                child: ListTile(
                  leading: const Icon(Icons.event_available_outlined),
                  title: Text(
                    '${balance['annual']} annual leave days available',
                  ),
                  subtitle: Text(
                    'Sick leave · ${balance['sickFull']} full pay · ${balance['sickHalf']} half pay\nCycle ends ${balance['endsOn']}',
                  ),
                ),
              )
            else
              const Text(
                'Your leave allowance is available once HR sets up your cycle.',
              ),
            FilledButton.icon(
              onPressed: () async {
                final created = await Navigator.of(context).push<bool>(
                  MaterialPageRoute(
                    builder: (_) =>
                        _NewRequest(api: api, path: path, data: data),
                  ),
                );
                if (mounted && created == true) refresh();
              },
              icon: const Icon(Icons.add),
              label: const Text('New request'),
            ),
            const SizedBox(height: 12),
            if (items.isEmpty) const Text('You have no requests yet.'),
            for (final row in items)
              Card(
                child: ListTile(
                  title: Text(row['subject'] as String),
                  subtitle: Text(
                    '${_kinds[row['kind']]} · ${_statuses[row['status']]}',
                  ),
                  trailing: const Icon(Icons.chevron_right),
                  onTap: () async {
                    await Navigator.of(context).push(
                      MaterialPageRoute(
                        builder: (_) => _RequestThread(
                          api: api,
                          path: '$path/${row['id']}',
                        ),
                      ),
                    );
                    if (mounted) refresh();
                  },
                ),
              ),
          ],
        );
      },
    ),
  );
}

class _NewRequest extends StatefulWidget {
  const _NewRequest({
    required this.api,
    required this.path,
    required this.data,
  });
  final ApiClient api;
  final String path;
  final Map<String, dynamic> data;
  @override
  State<_NewRequest> createState() => _NewRequestState();
}

class _NewRequestState extends State<_NewRequest> {
  final form = GlobalKey<FormState>();
  final subject = TextEditingController(text: _kinds['ANNUAL']);
  final details = TextEditingController();
  String kind = 'ANNUAL';
  String? branch, error;
  DateTime? start, end;
  bool busy = false;
  bool get isLeave => _leave.containsKey(kind);

  @override
  void dispose() {
    subject.dispose();
    details.dispose();
    super.dispose();
  }

  Future<void> selectDate(bool first) async {
    final today = _nairobiToday();
    final min = !first && start != null
        ? start!
        : kind == 'ANNUAL'
        ? today
        : DateTime(today.year - 1);
    final selected = await showDatePicker(
      context: context,
      firstDate: min,
      lastDate: DateTime(today.year + 2),
      initialDate: (first ? start : end) ?? (min.isAfter(today) ? min : today),
    );
    if (!mounted || selected == null) return;
    setState(() {
      if (first) {
        start = selected;
        if (end?.isBefore(selected) ?? false) end = null;
      } else {
        end = selected;
      }
    });
  }

  Future<void> submit(String branchId) async {
    if (busy || !(form.currentState?.validate() ?? false)) return;
    if (isLeave && (start == null || end == null)) {
      setState(() => error = 'Choose the first and last leave days.');
      return;
    }
    setState(() {
      busy = true;
      error = null;
    });
    try {
      await widget.api.post<Map<String, dynamic>>(
        widget.path,
        data: {
          'branchId': branchId,
          'kind': kind,
          'subject': subject.text.trim(),
          if (details.text.trim().isNotEmpty) 'details': details.text.trim(),
          if (isLeave) 'startsOn': _isoDate.format(start!),
          if (isLeave) 'endsOn': _isoDate.format(end!),
        },
      );
      if (mounted) Navigator.pop(context, true);
    } catch (cause) {
      if (mounted) setState(() => error = apiErrorMessage(cause));
    } finally {
      if (mounted) setState(() => busy = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    final branches = (widget.data['branches'] as List)
        .cast<Map<String, dynamic>>()
        .where(
          (row) =>
              !isLeave ||
              (widget.data['leaveBranches'] as List).contains(row['id']),
        )
        .toList();
    final selected = branches.any((row) => row['id'] == branch)
        ? branch
        : branches.firstOrNull?['id'] as String?;
    return Scaffold(
      appBar: AppBar(title: const Text('New employee request')),
      body: Form(
        key: form,
        child: ListView(
          padding: const EdgeInsets.all(16),
          children: [
            DropdownButtonFormField<String>(
              isExpanded: true,
              initialValue: kind,
              decoration: const InputDecoration(labelText: 'Request type'),
              items: _kinds.entries
                  .map(
                    (row) => DropdownMenuItem(
                      value: row.key,
                      child: Text(row.value, overflow: TextOverflow.ellipsis),
                    ),
                  )
                  .toList(),
              onChanged: busy
                  ? null
                  : (next) {
                      if (next == null) return;
                      setState(() {
                        kind = next;
                        subject.text = _kinds[next]!;
                        start = null;
                        end = null;
                      });
                    },
            ),
            DropdownButtonFormField<String>(
              key: ValueKey(branches.map((row) => row['id']).join(',')),
              isExpanded: true,
              initialValue: selected,
              decoration: const InputDecoration(labelText: 'Branch'),
              items: branches
                  .map(
                    (row) => DropdownMenuItem(
                      value: row['id'] as String,
                      child: Text(row['name'] as String),
                    ),
                  )
                  .toList(),
              onChanged: busy ? null : (next) => setState(() => branch = next),
            ),
            if (selected == null)
              Text(
                isLeave
                    ? 'Ask HR to link your staff profile to your account and branch.'
                    : 'No branch is available for this request.',
              ),
            TextFormField(
              controller: subject,
              enabled: !busy,
              maxLength: 120,
              decoration: const InputDecoration(labelText: 'Subject'),
              validator: (value) =>
                  (value?.trim().length ?? 0) < 3 ? 'Enter a subject.' : null,
            ),
            if (isLeave) ...[
              OutlinedButton(
                onPressed: busy ? null : () => selectDate(true),
                child: Text(
                  start == null
                      ? 'Choose first day'
                      : 'First day · ${_isoDate.format(start!)}',
                ),
              ),
              OutlinedButton(
                onPressed: busy ? null : () => selectDate(false),
                child: Text(
                  end == null
                      ? 'Choose last day'
                      : 'Last day · ${_isoDate.format(end!)}',
                ),
              ),
            ],
            if (kind == 'SICK' || kind == 'PRE_ADOPTIVE')
              const Text('Arrange supporting documents privately with HR.'),
            TextFormField(
              controller: details,
              enabled: !busy,
              maxLines: 4,
              maxLength: 1600,
              decoration: const InputDecoration(
                labelText: 'Message to HR (optional)',
              ),
            ),
            if (error != null)
              Text(
                error!,
                style: TextStyle(color: Theme.of(context).colorScheme.error),
              ),
            FilledButton(
              onPressed: busy || selected == null
                  ? null
                  : () => submit(selected),
              child: Text(busy ? 'Submitting…' : 'Submit request'),
            ),
          ],
        ),
      ),
    );
  }
}

class _RequestThread extends StatefulWidget {
  const _RequestThread({required this.api, required this.path});
  final ApiClient api;
  final String path;
  @override
  State<_RequestThread> createState() => _RequestThreadState();
}

class _RequestThreadState extends State<_RequestThread> {
  final message = TextEditingController();
  late Future<Map<String, dynamic>> request;
  String? error;
  bool busy = false;

  @override
  void initState() {
    super.initState();
    request = widget.api.get<Map<String, dynamic>>(widget.path);
  }

  @override
  void dispose() {
    message.dispose();
    super.dispose();
  }

  Future<void> send(String action) async {
    if (busy) return;
    final text = message.text.trim();
    if (action != 'WITHDRAW' && text.length < 2) {
      setState(() => error = 'Enter a message for HR.');
      return;
    }
    setState(() {
      busy = true;
      error = null;
    });
    try {
      await widget.api.post<Map<String, dynamic>>(
        '${widget.path}/respond',
        data: {'action': action, if (action != 'WITHDRAW') 'text': text},
      );
      if (mounted) {
        message.clear();
        setState(
          () => request = widget.api.get<Map<String, dynamic>>(widget.path),
        );
      }
    } catch (cause) {
      if (mounted) setState(() => error = apiErrorMessage(cause));
    } finally {
      if (mounted) setState(() => busy = false);
    }
  }

  @override
  Widget build(BuildContext context) => Scaffold(
    appBar: AppBar(title: const Text('Request details')),
    body: FutureBuilder<Map<String, dynamic>>(
      future: request,
      builder: (context, snapshot) {
        if (snapshot.connectionState != ConnectionState.done) {
          return const Center(child: CircularProgressIndicator());
        }
        if (snapshot.hasError) {
          return Center(child: Text(apiErrorMessage(snapshot.error!)));
        }
        final data = snapshot.data!;
        final normal = ['SUBMITTED', 'NEEDS_INFO'].contains(data['status']);
        final start = data['startsOn'] as String?;
        final cancel =
            data['status'] == 'APPROVED' &&
            start != null &&
            start.compareTo(_isoDate.format(_nairobiToday())) > 0;
        return ListView(
          padding: const EdgeInsets.all(16),
          children: [
            Text(
              data['subject'] as String,
              style: Theme.of(context).textTheme.titleLarge,
            ),
            Text(_statuses[data['status']] ?? 'Pending'),
            if (start != null) Text('$start to ${data['endsOn']}'),
            if (data['details'] != null)
              SelectableText(data['details'] as String),
            for (final row in data['messages'] as List)
              ListTile(
                title: Text(row['authorRole'] == 'HR' ? 'HR' : 'You'),
                subtitle: SelectableText(row['text'] as String),
              ),
            if (error != null)
              Text(
                error!,
                style: TextStyle(color: Theme.of(context).colorScheme.error),
              ),
            if (normal || cancel) ...[
              TextField(
                controller: message,
                enabled: !busy,
                maxLength: 1600,
                maxLines: 3,
                decoration: const InputDecoration(labelText: 'Message to HR'),
              ),
              FilledButton(
                onPressed: busy
                    ? null
                    : () => send(cancel ? 'REQUEST_CANCELLATION' : 'REPLY'),
                child: Text(cancel ? 'Request cancellation' : 'Send message'),
              ),
            ],
            if (normal)
              TextButton(
                onPressed: busy
                    ? null
                    : () async {
                        final confirmed = await showDialog<bool>(
                          context: context,
                          builder: (dialog) => AlertDialog(
                            title: const Text('Withdraw this request?'),
                            actions: [
                              TextButton(
                                onPressed: () => Navigator.pop(dialog, false),
                                child: const Text('Keep request'),
                              ),
                              FilledButton(
                                onPressed: () => Navigator.pop(dialog, true),
                                child: const Text('Withdraw'),
                              ),
                            ],
                          ),
                        );
                        if (mounted && confirmed == true) {
                          await send('WITHDRAW');
                        }
                      },
                child: const Text('Withdraw request'),
              ),
          ],
        );
      },
    ),
  );
}
