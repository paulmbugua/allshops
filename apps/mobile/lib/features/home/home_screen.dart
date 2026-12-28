import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter/gestures.dart';
import 'package:flutter/services.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import '../../app.dart';
import '../../core/models.dart';
import '../appointments/appointments_screen.dart';
import '../auth/welcome_screen.dart';
import '../auth/login_screen.dart';
import '../business/business_details_screen.dart';
import '../modules/module_config.dart';
import '../modules/module_screen.dart';
import '../modules/workspace_screen.dart';
import '../modules/print_centre.dart';
import '../manufacturing/manufacturing_screen.dart';
import '../modules/fleet_screen.dart';
import '../pos/pos_screen.dart';
import '../purchases/purchases_screen.dart';
import '../reconciliation/reconciliation_screen.dart';
import '../subscription/subscription_screen.dart';
import '../staff_portal/staff_portal.dart';
import '../staff_portal/employee_services_screen.dart';
import '../staff_portal/hr_documents_screen.dart';
import '../support/support_screen.dart';
import '../users/users_screen.dart';

class HomeScreen extends ConsumerStatefulWidget {
  const HomeScreen({super.key, required this.user, required this.membership});
  final CurrentUser user;
  final Membership membership;
  @override
  ConsumerState<HomeScreen> createState() => _HomeScreenState();
}

class _HomeScreenState extends ConsumerState<HomeScreen>
    with WidgetsBindingObserver {
  int index = 0;
  Timer? idleTimer;
  DateTime lastActivity = DateTime.now();
  Duration idleDuration = const Duration(minutes: 5);
  bool locking = false;
  bool showManufacturing = false;
  bool get idleLockEnabled => widget.membership.role == 'CASHIER';

  @override
  void initState() {
    super.initState();
    if (widget.membership.hasPermission('manufacturing.read')) {
      unawaited(_loadManufacturing());
    }
    if (!idleLockEnabled) return;
    WidgetsBinding.instance.addObserver(this);
    GestureBinding.instance.pointerRouter.addGlobalRoute(_registerPointer);
    HardwareKeyboard.instance.addHandler(_registerKey);
    _trackActivity();
    unawaited(_loadIdleTimeout());
  }

  Future<void> _loadManufacturing() async {
    try {
      final details = await ref
          .read(apiProvider)
          .get<Map<String, dynamic>>(
            '/organizations/${widget.membership.organizationId}',
          );
      if (mounted &&
          const ['FACTORY', 'BAKERY'].contains(details['businessType'])) {
        setState(() => showManufacturing = true);
      }
    } on Object {
      // The workspace can be discovered once the business profile is available.
    }
  }

  Future<void> _loadIdleTimeout() async {
    try {
      final business = await ref
          .read(apiProvider)
          .get<Map<String, dynamic>>(
            '/organizations/${widget.membership.organizationId}',
          );
      final minutes = business['idleTimeoutMinutes'];
      if (!mounted || minutes is! int || minutes < 1 || minutes > 120) return;
      idleDuration = Duration(minutes: minutes);
      _scheduleIdleLock();
    } catch (_) {
      // The default timeout applies when the business settings are offline.
    }
  }

  void _trackActivity() {
    if (!idleLockEnabled || locking) return;
    lastActivity = DateTime.now();
    _scheduleIdleLock();
  }

  void _registerPointer(PointerEvent event) {
    if (event is PointerDownEvent ||
        event is PointerSignalEvent ||
        event is PointerMoveEvent) {
      _trackActivity();
    }
  }

  bool _registerKey(KeyEvent event) {
    _trackActivity();
    return false;
  }

  void _scheduleIdleLock() {
    if (locking) return;
    idleTimer?.cancel();
    final remaining = idleDuration - DateTime.now().difference(lastActivity);
    idleTimer = Timer(
      remaining.isNegative ? Duration.zero : remaining,
      _lockRegister,
    );
  }

  Future<void> _lockRegister() async {
    if (!mounted || locking) return;
    locking = true;
    final api = ref.read(apiProvider);
    final organizationId = widget.membership.organizationId;
    final navigator = Navigator.of(context);
    // Remove operational routes immediately so they cannot be reached with Back.
    final clearingSession = api.logout();
    navigator.pushAndRemoveUntil<void>(
      MaterialPageRoute(
        builder: (_) => LoginScreen(
          registerOrganizationId: organizationId,
          clearingSession: clearingSession,
        ),
      ),
      (_) => false,
    );
  }

  @override
  void didChangeAppLifecycleState(AppLifecycleState state) {
    if (state == AppLifecycleState.resumed) {
      _scheduleIdleLock();
    } else {
      idleTimer?.cancel();
    }
  }

  @override
  void dispose() {
    idleTimer?.cancel();
    if (idleLockEnabled) {
      WidgetsBinding.instance.removeObserver(this);
      GestureBinding.instance.pointerRouter.removeGlobalRoute(_registerPointer);
      HardwareKeyboard.instance.removeHandler(_registerKey);
    }
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    if (widget.membership.role == 'LABOURER') {
      return _LabourerHome(membership: widget.membership, onLogout: _logout);
    }
    final canUsePos = widget.membership.hasAllPermissions(const [
      'catalogue.read',
      'sale.create',
      'payment.record',
    ]);
    final pages = <Widget>[
      DashboardTab(
        user: widget.user,
        membership: widget.membership,
        onOpenPos: canUsePos ? () => setState(() => index = 1) : null,
        onLogout: _logout,
        showManufacturing: showManufacturing,
      ),
      if (canUsePos)
        PosScreen(membership: widget.membership, active: index == 1),
      if (widget.membership.hasPermission('inventory.read'))
        WorkspaceScreen(
          membership: widget.membership,
          title: 'Stock control',
          subtitle: 'Live quantities, transfers, movements and catalogue.',
          paths: stockWorkspacePaths,
        ),
      if (widget.membership.hasPermission('report.dashboard') ||
          canOpenPrintCentre(widget.membership))
        WorkspaceScreen(
          membership: widget.membership,
          title: 'Reports',
          subtitle:
              'The same tenant- and branch-scoped numbers as your web workspace.',
          paths: reportWorkspacePaths,
        ),
    ];
    final destinations = <NavigationDestination>[
      NavigationDestination(
        icon: Icon(Icons.space_dashboard_outlined),
        selectedIcon: Icon(Icons.space_dashboard_rounded),
        label: tr(context, 'Home', 'Nyumbani'),
      ),
      if (canUsePos)
        NavigationDestination(
          icon: Icon(Icons.point_of_sale_outlined),
          selectedIcon: Icon(Icons.point_of_sale_rounded),
          label: tr(context, 'POS', 'Mauzo'),
        ),
      if (widget.membership.hasPermission('inventory.read'))
        NavigationDestination(
          icon: Icon(Icons.inventory_2_outlined),
          label: tr(context, 'Stock', 'Stoo'),
        ),
      if (widget.membership.hasPermission('report.dashboard') ||
          canOpenPrintCentre(widget.membership))
        NavigationDestination(
          icon: Icon(Icons.insights_outlined),
          label: tr(context, 'Reports', 'Ripoti'),
        ),
    ];
    final selectedIndex = index.clamp(0, pages.length - 1);
    return Scaffold(
      body: IndexedStack(index: selectedIndex, children: pages),
      bottomNavigationBar: NavigationBar(
        selectedIndex: selectedIndex,
        onDestinationSelected: (value) => setState(() => index = value),
        destinations: destinations,
      ),
    );
  }

  Future<void> _logout() async {
    await ref.read(apiProvider).logout();
    if (mounted) {
      Navigator.of(context).pushAndRemoveUntil(
        MaterialPageRoute(
          builder: (_) =>
              WelcomeScreen(shopName: widget.membership.organizationName),
        ),
        (_) => false,
      );
    }
  }
}

class _LabourerHome extends StatelessWidget {
  const _LabourerHome({required this.membership, required this.onLogout});

  final Membership membership;
  final VoidCallback onLogout;

  @override
  Widget build(BuildContext context) {
    final organizationId = membership.organizationId;
    final shortcuts = [
      (
        Icons.event_available_outlined,
        tr(context, 'Employee services', 'Huduma za wafanyakazi'),
        EmployeeServicesScreen(organizationId: organizationId),
      ),
      (
        Icons.payments_outlined,
        tr(context, 'My payslips', 'Hati zangu za mshahara'),
        MyPayslipsScreen(organizationId: organizationId),
      ),
      (
        Icons.description_outlined,
        tr(context, 'My HR documents', 'Nyaraka zangu za ajira'),
        HrDocumentsScreen(organizationId: organizationId),
      ),
      (
        Icons.school_outlined,
        tr(context, 'My training', 'Mafunzo yangu'),
        MyTrainingScreen(organizationId: organizationId),
      ),
    ];
    return Scaffold(
      appBar: AppBar(
        title: Text(tr(context, 'My work', 'Kazi yangu')),
        actions: [
          IconButton(
            onPressed: onLogout,
            tooltip: tr(context, 'Sign out', 'Ondoka'),
            icon: const Icon(Icons.logout_rounded),
          ),
        ],
      ),
      body: ListView(
        padding: const EdgeInsets.all(20),
        children: [
          Text(
            membership.organizationName,
            style: Theme.of(context).textTheme.headlineSmall,
          ),
          Text(
            [
              if (membership.branchName != null) membership.branchName!,
              membership.employeeNumber,
            ].join(' • '),
          ),
          const SizedBox(height: 18),
          for (final (icon, label, screen) in shortcuts)
            Card(
              child: ListTile(
                leading: Icon(icon),
                title: Text(label),
                trailing: const Icon(Icons.chevron_right_rounded),
                onTap: () => Navigator.of(
                  context,
                ).push<void>(MaterialPageRoute(builder: (_) => screen)),
              ),
            ),
        ],
      ),
    );
  }
}

class DashboardTab extends StatelessWidget {
  const DashboardTab({
    super.key,
    required this.user,
    required this.membership,
    this.onOpenPos,
    required this.onLogout,
    this.showManufacturing = false,
  });
  final CurrentUser user;
  final Membership membership;
  final VoidCallback? onOpenPos;
  final VoidCallback onLogout;
  final bool showManufacturing;
  static const paths = [
    'business-details',
    'products',
    'sales',
    'customers',
    'purchases',
    'suppliers',
    'expenses',
    'expense-categories',
    'appointments',
    'staff',
    'commissions',
    'commission-rules',
    'branches',
    'users',
    'devices',
    'subscription',
    'billing',
    'sync/conflicts',
    'pilot-readiness',
    'support/diagnostics',
    'reconciliation',
  ];

  @override
  Widget build(BuildContext context) {
    final allowedPaths = paths
        .where((path) {
          if (path == 'reconciliation') {
            return membership.hasPermission('reconciliation.submit') ||
                membership.hasPermission('reconciliation.read_all');
          }
          final permission = moduleReadPermission(path);
          return permission == null || membership.hasPermission(permission);
        })
        .toList(growable: false);
    return SafeArea(
      child: CustomScrollView(
        slivers: [
          SliverPadding(
            padding: const EdgeInsets.fromLTRB(20, 18, 20, 12),
            sliver: SliverToBoxAdapter(
              child: Row(
                children: [
                  Container(
                    width: 48,
                    height: 48,
                    alignment: Alignment.center,
                    decoration: BoxDecoration(
                      gradient: const LinearGradient(
                        colors: [Color(0xFF0F6FC6), Color(0xFF0B4F91)],
                      ),
                      borderRadius: BorderRadius.circular(16),
                      boxShadow: const [
                        BoxShadow(
                          color: Color(0x330B4F91),
                          blurRadius: 14,
                          offset: Offset(0, 6),
                        ),
                      ],
                    ),
                    child: const Text(
                      '✦',
                      style: TextStyle(color: Colors.white, fontSize: 23),
                    ),
                  ),
                  const Spacer(),
                  PopupMenuButton<String>(
                    onSelected: (value) {
                      if (value == 'logout') onLogout();
                      if (value == 'fleet') {
                        Navigator.of(context).push<void>(MaterialPageRoute(builder: (_) => FleetScreen(membership: membership)));
                        return;
                      }
                      if (value == 'manufacturing') {
                        Navigator.of(context).push<void>(
                          MaterialPageRoute(
                            builder: (_) =>
                                ManufacturingScreen(membership: membership),
                          ),
                        );
                      }
                      if ([
                        'my-payslips',
                        'my-training',
                        'employee-services',
                      ].contains(value)) {
                        Navigator.of(context).push(
                          MaterialPageRoute(
                            builder: (_) => switch (value) {
                              'my-payslips' => MyPayslipsScreen(
                                organizationId: membership.organizationId,
                              ),
                              'my-training' => MyTrainingScreen(
                                organizationId: membership.organizationId,
                              ),
                              _ => EmployeeServicesScreen(
                                organizationId: membership.organizationId,
                              ),
                            },
                          ),
                        );
                      }
                      if (value == 'language-en' || value == 'language-sw') {
                        AppLanguageScope.of(
                          context,
                        ).setLanguage(value.endsWith('sw') ? 'sw' : 'en');
                      }
                    },
                    itemBuilder: (_) => [
                      PopupMenuItem(
                        enabled: false,
                        child: Column(
                          crossAxisAlignment: CrossAxisAlignment.start,
                          children: [
                            Text(
                              user.name,
                              style: const TextStyle(
                                fontWeight: FontWeight.w900,
                              ),
                            ),
                            Text(
                              user.email,
                              style: const TextStyle(fontSize: 12),
                            ),
                          ],
                        ),
                      ),
                      const PopupMenuDivider(),
                      if (membership.hasPermission('expense.read'))
                        const PopupMenuItem(value: 'fleet', child: Text('Fleet & vehicle costs')),
                      if (showManufacturing)
                        const PopupMenuItem(
                          value: 'manufacturing',
                          child: Text('Manufacturing'),
                        ),
                      if (membership.hasPermission(
                        'organization.read',
                      )) ...const [
                        PopupMenuItem(
                          value: 'my-payslips',
                          child: Text('My payslips'),
                        ),
                        PopupMenuItem(
                          value: 'my-training',
                          child: Text('My training'),
                        ),
                        PopupMenuItem(
                          value: 'employee-services',
                          child: Text('Employee services'),
                        ),
                      ],
                      PopupMenuItem(
                        value: AppLanguageScope.of(context).isSwahili
                            ? 'language-en'
                            : 'language-sw',
                        child: Row(
                          children: [
                            const Icon(Icons.language_rounded),
                            const SizedBox(width: 10),
                            Text(
                              AppLanguageScope.of(context).isSwahili
                                  ? 'English'
                                  : 'Kiswahili',
                            ),
                          ],
                        ),
                      ),
                      const PopupMenuItem(
                        value: 'logout',
                        child: Row(
                          children: [
                            Icon(Icons.logout_rounded),
                            SizedBox(width: 10),
                            Text('Sign out'),
                          ],
                        ),
                      ),
                    ],
                    child: CircleAvatar(
                      backgroundColor: const Color(0xFFDCEEFF),
                      child: Text(
                        user.name.isEmpty ? 'U' : user.name[0].toUpperCase(),
                        style: const TextStyle(
                          fontWeight: FontWeight.w900,
                          color: Color(0xFF0B4F91),
                        ),
                      ),
                    ),
                  ),
                ],
              ),
            ),
          ),
          SliverPadding(
            padding: const EdgeInsets.all(20),
            sliver: SliverToBoxAdapter(
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  Text(
                    '${tr(context, 'Good day', 'Habari')}, ${user.name.split(' ').first}',
                    style: const TextStyle(
                      fontSize: 13,
                      color: Colors.blueGrey,
                      fontWeight: FontWeight.w700,
                    ),
                  ),
                  const SizedBox(height: 5),
                  Text(
                    membership.organizationName,
                    style: const TextStyle(
                      fontSize: 30,
                      fontWeight: FontWeight.w900,
                      letterSpacing: -1.2,
                    ),
                  ),
                  const SizedBox(height: 4),
                  Text(
                    '${membership.employeeNumber}  •  ${membership.branchName ?? 'All branches'}  •  ${membership.role.replaceAll('_', ' ')}',
                    style: const TextStyle(
                      color: Colors.blueGrey,
                      fontWeight: FontWeight.w600,
                    ),
                  ),
                  const SizedBox(height: 18),
                  Container(
                    padding: const EdgeInsets.all(22),
                    decoration: BoxDecoration(
                      gradient: const LinearGradient(
                        begin: Alignment.topLeft,
                        end: Alignment.bottomRight,
                        colors: [Color(0xFF0B4F91), Color(0xFF0F6FC6)],
                      ),
                      borderRadius: BorderRadius.circular(24),
                      boxShadow: const [
                        BoxShadow(
                          color: Color(0x3D0B4F91),
                          blurRadius: 22,
                          offset: Offset(0, 10),
                        ),
                      ],
                    ),
                    child: Row(
                      children: [
                        Expanded(
                          child: Column(
                            crossAxisAlignment: CrossAxisAlignment.start,
                            children: [
                              Text(
                                tr(
                                  context,
                                  'Ready to sell?',
                                  'Uko tayari kuuza?',
                                ),
                                style: TextStyle(
                                  color: Colors.white,
                                  fontSize: 24,
                                  fontWeight: FontWeight.w900,
                                ),
                              ),
                              SizedBox(height: 6),
                              Text(
                                tr(
                                  context,
                                  'Fast checkout. Cash or local card. Offline-safe.',
                                  'Malipo ya haraka kwa pesa, mobile money au kadi, hata bila mtandao.',
                                ),
                                style: TextStyle(
                                  color: Color(0xFFE3F2FF),
                                  height: 1.4,
                                ),
                              ),
                            ],
                          ),
                        ),
                        if (onOpenPos != null)
                          FilledButton.tonal(
                            onPressed: onOpenPos,
                            style: FilledButton.styleFrom(
                              backgroundColor: Colors.white,
                              foregroundColor: const Color(0xFF0B4F91),
                            ),
                            child: const Icon(Icons.arrow_forward_rounded),
                          ),
                      ],
                    ),
                  ),
                ],
              ),
            ),
          ),
          SliverPadding(
            padding: EdgeInsets.fromLTRB(20, 5, 20, 10),
            sliver: SliverToBoxAdapter(
              child: Text(
                tr(
                  context,
                  'Your POS + ERP workspace',
                  'Mfumo wako wa POS + ERP',
                ),
                style: TextStyle(fontSize: 18, fontWeight: FontWeight.w900),
              ),
            ),
          ),
          SliverPadding(
            padding: const EdgeInsets.fromLTRB(20, 4, 20, 28),
            sliver: SliverGrid(
              delegate: SliverChildBuilderDelegate((context, i) {
                final item = configFor(allowedPaths[i], allowedPaths[i]);
                return InkWell(
                  borderRadius: BorderRadius.circular(22),
                  onTap: () => Navigator.push(
                    context,
                    MaterialPageRoute(
                      builder: (_) => item.path == 'subscription'
                          ? SubscriptionScreen(membership: membership)
                          : item.path == 'support/diagnostics'
                          ? SupportScreen(membership: membership)
                          : item.path == 'appointments'
                          ? AppointmentsScreen(membership: membership)
                          : item.path == 'purchases'
                          ? PurchasesScreen(membership: membership)
                          : item.path == 'reconciliation'
                          ? ReconciliationScreen(membership: membership)
                          : item.path == 'users'
                          ? UsersScreen(membership: membership)
                          : item.path == 'business-details'
                          ? BusinessDetailsScreen(membership: membership)
                          : ModuleScreen(
                              membership: membership,
                              title: item.title,
                              path: item.path,
                            ),
                    ),
                  ),
                  child: Card(
                    child: Padding(
                      padding: const EdgeInsets.all(16),
                      child: Column(
                        crossAxisAlignment: CrossAxisAlignment.start,
                        children: [
                          Container(
                            width: 44,
                            height: 44,
                            decoration: BoxDecoration(
                              color: item.color.withValues(alpha: .13),
                              borderRadius: BorderRadius.circular(14),
                            ),
                            child: Icon(item.icon, color: item.color),
                          ),
                          const Spacer(),
                          Text(
                            translateLabel(context, item.title),
                            maxLines: 1,
                            overflow: TextOverflow.ellipsis,
                            style: const TextStyle(
                              fontWeight: FontWeight.w900,
                              fontSize: 14,
                            ),
                          ),
                          const SizedBox(height: 2),
                          Text(
                            tr(context, 'Open workspace', 'Fungua mfumo'),
                            style: TextStyle(
                              color: Colors.blueGrey,
                              fontSize: 10,
                            ),
                          ),
                        ],
                      ),
                    ),
                  ),
                );
              }, childCount: allowedPaths.length),
              gridDelegate: const SliverGridDelegateWithFixedCrossAxisCount(
                crossAxisCount: 3,
                mainAxisSpacing: 12,
                crossAxisSpacing: 12,
                childAspectRatio: .82,
              ),
            ),
          ),
        ],
      ),
    );
  }
}
