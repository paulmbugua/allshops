import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import '../../app.dart';
import '../../core/api_client.dart';
import '../../core/models.dart';
import '../home/home_screen.dart';
import 'forgot_password_screen.dart';
import 'register_screen.dart';
import 'account_link_screens.dart';

class LoginScreen extends ConsumerStatefulWidget {
  const LoginScreen({
    this.initialEmail,
    this.registerOrganizationId,
    this.staffOrganizationId,
    this.clearingSession,
    super.key,
  });
  final String? initialEmail;
  final String? registerOrganizationId;
  final String? staffOrganizationId;
  final Future<void>? clearingSession;
  @override
  ConsumerState<LoginScreen> createState() => _LoginScreenState();
}

class _LoginScreenState extends ConsumerState<LoginScreen> {
  final email = TextEditingController();
  final employeeNumber = TextEditingController();
  final companyCode = TextEditingController();
  bool useCompanyCode = false;
  String? organizationId;
  String? companyName;
  final password = TextEditingController();
  bool employeeSignIn = false;
  bool busy = false;
  bool resending = false;
  bool activationRequired = false;
  bool activationSent = false;
  String? error;
  @override
  void initState() {
    super.initState();
    email.text = widget.initialEmail ?? '';
    organizationId =
        widget.registerOrganizationId ?? widget.staffOrganizationId;
    employeeSignIn = organizationId != null;
    _loadCompany();
  }

  Future<void> _loadCompany() async {
    final api = ref.read(apiProvider);
    final id = organizationId ?? await api.rememberedOrganization();
    if (!mounted || id == null) return;
    if (organizationId == null) {
      setState(() {
        organizationId = id;
        employeeSignIn = email.text.isEmpty && password.text.isEmpty && !busy;
      });
    }
    try {
      final company = await api.get<Map<String, dynamic>>(
        '/organizations/$id/welcome',
      );
      if (mounted) setState(() => companyName = company['name'] as String?);
    } on Object {
      // Login can still use the selected workspace ID.
    }
  }

  @override
  void dispose() {
    email.dispose();
    employeeNumber.dispose();
    companyCode.dispose();
    password.dispose();
    super.dispose();
  }

  Future<void> submit() async {
    if (busy) return;
    final useLinkedCompany = organizationId != null && !useCompanyCode;
    if (employeeSignIn &&
        !useLinkedCompany &&
        !RegExp(r'^(?!0{1,3}$)[0-9]{1,3}$').hasMatch(companyCode.text)) {
      setState(
        () => error = tr(
          context,
          'Enter a company code from 1 to 999.',
          'Weka msimbo wa kampuni kuanzia 1 hadi 999.',
        ),
      );
      return;
    }
    if (employeeSignIn &&
        !RegExp(r'^(?!0000)[0-9]{4}$').hasMatch(employeeNumber.text)) {
      setState(
        () => error = tr(
          context,
          'Enter your four-digit employee number.',
          'Weka namba yako ya mfanyakazi ya tarakimu nne.',
        ),
      );
      return;
    }
    setState(() {
      busy = true;
      error = null;
      activationRequired = false;
      activationSent = false;
    });
    try {
      await widget.clearingSession;
      if (!mounted) return;
      final api = ref.read(apiProvider);
      final body = await api.login(
        employeeSignIn ? employeeNumber.text : email.text,
        password.text,
        organizationId: employeeSignIn && useLinkedCompany
            ? organizationId
            : null,
        companyCode: employeeSignIn && !useLinkedCompany
            ? companyCode.text
            : null,
      );
      final user = CurrentUser.fromJson(body['user'] as Map<String, dynamic>);
      final requestedOrganizationId =
          body['signInOrganizationId'] as String? ?? organizationId;
      final companyMembership = user.memberships
          .where((member) => member.organizationId == requestedOrganizationId)
          .firstOrNull;
      final membership = employeeSignIn
          ? companyMembership
          : companyMembership ?? user.memberships.firstOrNull;
      if (membership == null) {
        throw Exception('No active business membership is available.');
      }
      await api.rememberOrganization(membership.organizationId);
      if (!mounted) return;
      if (user.mustChangePassword) {
        await Navigator.of(context).pushAndRemoveUntil(
          MaterialPageRoute(
            builder: (_) => TemporaryPasswordScreen(
              user: user,
              organizationId: membership.organizationId,
            ),
          ),
          (_) => false,
        );
        return;
      }
      await Navigator.of(context).pushAndRemoveUntil(
        MaterialPageRoute(
          builder: (_) => HomeScreen(user: user, membership: membership),
        ),
        (_) => false,
      );
    } catch (value) {
      if (!mounted) return;
      final needsActivation = apiErrorCode(value) == 'EMAIL_NOT_VERIFIED';
      setState(() {
        activationRequired = needsActivation;
        error = needsActivation ? null : apiErrorMessage(value);
      });
    } finally {
      if (mounted) setState(() => busy = false);
    }
  }

  Future<void> resendActivation() async {
    final address = email.text.trim();
    if (address.isEmpty) {
      setState(() {
        activationRequired = false;
        error = tr(
          context,
          'Enter your email address first.',
          'Weka barua pepe yako kwanza.',
        );
      });
      return;
    }
    setState(() {
      resending = true;
      activationSent = false;
      error = null;
    });
    try {
      await ref.read(apiProvider).resendActivation(address);
      if (mounted) setState(() => activationSent = true);
    } catch (value) {
      if (mounted) setState(() => error = apiErrorMessage(value));
    } finally {
      if (mounted) setState(() => resending = false);
    }
  }

  @override
  Widget build(BuildContext context) => Scaffold(
    body: SafeArea(
      child: Center(
        child: SingleChildScrollView(
          padding: const EdgeInsets.all(24),
          child: ConstrainedBox(
            constraints: const BoxConstraints(maxWidth: 440),
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.stretch,
              children: [
                Container(
                  width: 64,
                  height: 64,
                  alignment: Alignment.center,
                  decoration: BoxDecoration(
                    color: Theme.of(context).colorScheme.primary,
                    borderRadius: BorderRadius.circular(20),
                  ),
                  child: const Text(
                    '✦',
                    style: TextStyle(color: Colors.white, fontSize: 30),
                  ),
                ),
                const SizedBox(height: 28),
                Text(
                  widget.registerOrganizationId != null
                      ? tr(context, 'Register locked', 'Rejista imefungwa')
                      : tr(context, 'Welcome back', 'Karibu tena'),
                  style: const TextStyle(
                    fontSize: 40,
                    fontWeight: FontWeight.w900,
                    letterSpacing: -1.8,
                  ),
                ),
                const SizedBox(height: 8),
                Text(
                  tr(
                    context,
                    'Sign in to open your AllShops workspace.',
                    'Ingia ili ufungue mfumo wako wa AllShops POS + ERP.',
                  ),
                  style: TextStyle(
                    color: Colors.blueGrey.shade500,
                    fontSize: 16,
                  ),
                ),
                const SizedBox(height: 36),
                DropdownButtonFormField<bool>(
                  key: ValueKey(organizationId),
                  initialValue: employeeSignIn,
                  decoration: InputDecoration(
                    labelText: tr(context, 'Sign in with', 'Ingia kwa'),
                  ),
                  items: [
                    DropdownMenuItem(
                      value: false,
                      child: Text(tr(context, 'Email address', 'Barua pepe')),
                    ),
                    DropdownMenuItem(
                      value: true,
                      child: Text(
                        tr(context, 'Employee number', 'Namba ya mfanyakazi'),
                      ),
                    ),
                  ],
                  onChanged: busy
                      ? null
                      : (value) {
                          setState(() {
                            employeeSignIn = value ?? false;
                            activationRequired = false;
                            activationSent = false;
                            error = null;
                          });
                        },
                ),
                const SizedBox(height: 14),
                if (employeeSignIn) ...[
                  if (organizationId != null &&
                      !useCompanyCode &&
                      companyName != null) ...[
                    Text(
                      tr(
                        context,
                        'Signing in to $companyName',
                        'Unaingia $companyName',
                      ),
                      style: Theme.of(context).textTheme.titleSmall,
                    ),
                    const SizedBox(height: 12),
                  ],
                  if (organizationId == null || useCompanyCode)
                    TextField(
                      controller: companyCode,
                      keyboardType: TextInputType.number,
                      inputFormatters: [FilteringTextInputFormatter.digitsOnly],
                      maxLength: 3,
                      textInputAction: TextInputAction.next,
                      decoration: InputDecoration(
                        labelText: tr(
                          context,
                          'Company code',
                          'Msimbo wa kampuni',
                        ),
                      ),
                    ),
                  if (organizationId != null &&
                      widget.registerOrganizationId == null)
                    TextButton(
                      onPressed: busy
                          ? null
                          : () => setState(() {
                              useCompanyCode = !useCompanyCode;
                              error = null;
                            }),
                      child: Text(
                        useCompanyCode
                            ? tr(
                                context,
                                'Use selected company',
                                'Tumia kampuni iliyochaguliwa',
                              )
                            : tr(
                                context,
                                'Enter a different company code',
                                'Weka msimbo wa kampuni nyingine',
                              ),
                      ),
                    ),
                  TextField(
                    controller: employeeNumber,
                    keyboardType: TextInputType.number,
                    inputFormatters: [FilteringTextInputFormatter.digitsOnly],
                    maxLength: 4,
                    textInputAction: TextInputAction.next,
                    decoration: InputDecoration(
                      labelText: tr(
                        context,
                        'Employee number',
                        'Namba ya mfanyakazi',
                      ),
                    ),
                  ),
                ] else
                  TextField(
                    controller: email,
                    keyboardType: TextInputType.emailAddress,
                    textInputAction: TextInputAction.next,
                    decoration: InputDecoration(
                      labelText: tr(context, 'Email address', 'Barua pepe'),
                      prefixIcon: const Icon(Icons.alternate_email_rounded),
                    ),
                  ),
                const SizedBox(height: 14),
                TextField(
                  controller: password,
                  obscureText: true,
                  onSubmitted: (_) => submit(),
                  decoration: InputDecoration(
                    labelText: tr(context, 'Password', 'Nenosiri'),
                    prefixIcon: const Icon(Icons.lock_outline_rounded),
                  ),
                ),
                Align(
                  alignment: Alignment.centerRight,
                  child: TextButton(
                    onPressed: () => Navigator.of(context).push(
                      MaterialPageRoute(
                        builder: (_) => const ForgotPasswordScreen(),
                      ),
                    ),
                    child: Text(
                      tr(context, 'Forgot password?', 'Umesahau nenosiri?'),
                    ),
                  ),
                ),
                if (activationRequired)
                  Padding(
                    padding: const EdgeInsets.only(top: 14),
                    child: _SignInNotice(
                      icon: activationSent
                          ? Icons.mark_email_read_outlined
                          : Icons.mail_lock_outlined,
                      title: activationSent
                          ? tr(
                              context,
                              'Activation email sent',
                              'Ujumbe wa uanzishaji umetumwa',
                            )
                          : tr(
                              context,
                              'Activate your account',
                              'Washa akaunti yako',
                            ),
                      message: activationSent
                          ? tr(
                              context,
                              'Check your inbox and spam folder, open the secure activation link, then return here to sign in.',
                              'Angalia kikasha na barua taka, fungua kiungo salama cha uanzishaji, kisha urudi kuingia.',
                            )
                          : tr(
                              context,
                              'Before signing in, open the secure activation link we sent to your email.',
                              'Kabla ya kuingia, fungua kiungo salama tulichotuma kwa barua pepe.',
                            ),
                      actionLabel: resending
                          ? tr(context, 'Sending…', 'Inatuma…')
                          : tr(
                              context,
                              'Resend activation email',
                              'Tuma ujumbe wa uanzishaji tena',
                            ),
                      onAction: resending ? null : resendActivation,
                    ),
                  ),
                if (error != null)
                  Padding(
                    padding: const EdgeInsets.only(top: 14),
                    child: _SignInNotice(
                      icon: Icons.error_outline_rounded,
                      title: tr(
                        context,
                        'Unable to sign in',
                        'Imeshindikana kuingia',
                      ),
                      message: error!,
                    ),
                  ),
                const SizedBox(height: 22),
                ElevatedButton(
                  onPressed: busy ? null : submit,
                  child: Text(
                    busy
                        ? tr(context, 'Signing in…', 'Inaingia…')
                        : tr(context, 'Sign in securely', 'Ingia kwa usalama'),
                  ),
                ),
                const SizedBox(height: 10),
                OutlinedButton(
                  onPressed: busy
                      ? null
                      : () => Navigator.of(context).pushReplacement(
                          MaterialPageRoute(
                            builder: (_) => const RegisterScreen(),
                          ),
                        ),
                  child: Text(
                    tr(
                      context,
                      'New business? Create account',
                      'Biashara mpya? Fungua akaunti',
                    ),
                  ),
                ),
                const SizedBox(height: 10),
                TextButton.icon(
                  onPressed: busy
                      ? null
                      : () => Navigator.of(context).push(
                          MaterialPageRoute(
                            builder: (_) => const StaffActivationEntryScreen(),
                          ),
                        ),
                  icon: const Icon(Icons.verified_user_outlined),
                  label: Text(
                    tr(
                      context,
                      'Assigned staff? Activate account',
                      'Mfanyakazi aliyepewa jukumu? Washa akaunti',
                    ),
                  ),
                ),
                const SizedBox(height: 24),
                Text(
                  tr(
                    context,
                    'Your access follows the same roles, branch restrictions and subscription controls as AllShops Web.',
                    'Ruhusa, matawi na udhibiti wa usajili ni sawa kwenye wavuti na simu.',
                  ),
                  textAlign: TextAlign.center,
                  style: TextStyle(color: Colors.blueGrey, fontSize: 12),
                ),
              ],
            ),
          ),
        ),
      ),
    ),
  );
}

class _SignInNotice extends StatelessWidget {
  const _SignInNotice({
    required this.icon,
    required this.title,
    required this.message,
    this.actionLabel,
    this.onAction,
  });

  final IconData icon;
  final String title;
  final String message;
  final String? actionLabel;
  final VoidCallback? onAction;

  @override
  Widget build(BuildContext context) => Container(
    padding: const EdgeInsets.all(16),
    decoration: BoxDecoration(
      color: const Color(0xFFFFF2E2),
      border: Border.all(color: const Color(0xFFE8C98F)),
      borderRadius: BorderRadius.circular(18),
    ),
    child: Row(
      crossAxisAlignment: CrossAxisAlignment.start,
      children: [
        Container(
          width: 40,
          height: 40,
          alignment: Alignment.center,
          decoration: const BoxDecoration(
            color: Color(0xFFFFE1AA),
            shape: BoxShape.circle,
          ),
          child: Icon(icon, color: const Color(0xFF7A3E00), size: 22),
        ),
        const SizedBox(width: 12),
        Expanded(
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              Text(
                title,
                style: const TextStyle(
                  color: Color(0xFF4B2800),
                  fontWeight: FontWeight.w800,
                  fontSize: 15,
                ),
              ),
              const SizedBox(height: 4),
              Text(
                message,
                style: const TextStyle(
                  color: Color(0xFF654418),
                  fontSize: 13,
                  height: 1.35,
                ),
              ),
              if (actionLabel != null) ...[
                const SizedBox(height: 8),
                TextButton.icon(
                  onPressed: onAction,
                  style: TextButton.styleFrom(
                    padding: EdgeInsets.zero,
                    foregroundColor: const Color(0xFF7C123D),
                  ),
                  icon: const Icon(Icons.outgoing_mail, size: 18),
                  label: Text(actionLabel!),
                ),
              ],
            ],
          ),
        ),
      ],
    ),
  );
}
