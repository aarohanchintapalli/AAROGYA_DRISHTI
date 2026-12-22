import 'dart:convert';

import 'package:flutter/material.dart';
import 'package:flutter/services.dart';

void main() => runApp(const Drishti());

const navy = Color(0xff071a38);
const teal = Color(0xff006e68);
const bridge = MethodChannel('org.itda.drishti/local');
const locales = ['en', 'te', 'hi'];
const labels = ['English', 'తెలుగు', 'हिन्दी'];
const messages = [
  [
    'Mouth photo check',
    'Take a clear close-up in bright light. The photo check runs on this device.',
    'Use camera',
    'Choose photo',
    'Try a sample',
    'Village directory',
    'Find a village, mandal or PIN',
    'Patient & staff portal',
    'Online demo · Internet required',
    'Demo only • Not for clinical use',
    'Search by village, mandal or PIN',
    'No matches. Check the spelling or PIN.',
    'Could not open this tool. Please try again.',
    'Offline',
    'Directory unavailable',
  ],
  [
    'నోటి ఫోటో తనిఖీ',
    'మంచి వెలుతురులో దగ్గరగా ఫోటో తీయండి. ఫోటో తనిఖీ ఈ ఫోన్‌లోనే జరుగుతుంది.',
    'కెమెరా',
    'ఫోటో ఎంచుకోండి',
    'నమూనా చూడండి',
    'గ్రామాల జాబితా',
    'గ్రామం, మండలం లేదా పిన్ కోడ్',
    'రోగులు, సిబ్బంది పోర్టల్',
    'ఆన్‌లైన్ డెమో · ఇంటర్నెట్ అవసరం',
    'ప్రదర్శన కోసం మాత్రమే • వైద్య ఉపయోగం కోసం కాదు',
    'గ్రామం, మండలం లేదా పిన్ కోడ్ వెతకండి',
    'ఫలితాలు లేవు. పేరు లేదా పిన్ కోడ్ తనిఖీ చేయండి.',
    'మళ్లీ ప్రయత్నించండి.',
    'ఆఫ్‌లైన్',
    'జాబితా అందుబాటులో లేదు',
  ],
  [
    'मुंह की फोटो जाँच',
    'अच्छी रोशनी में पास से फोटो लें। जाँच इसी फ़ोन पर होगी।',
    'कैमरा',
    'फोटो चुनें',
    'नमूना देखें',
    'गाँव की सूची',
    'गाँव, मंडल या पिन खोजें',
    'मरीज़ और स्टाफ़ पोर्टल',
    'ऑनलाइन डेमो · इंटरनेट ज़रूरी है',
    'केवल डेमो • चिकित्सा उपयोग के लिए नहीं',
    'गाँव, मंडल या पिन खोजें',
    'कोई परिणाम नहीं। नाम या पिन जाँचें।',
    'कृपया फिर से कोशिश करें।',
    'ऑफ़लाइन',
    'सूची उपलब्ध नहीं है',
  ],
];

class Drishti extends StatelessWidget {
  const Drishti({super.key});
  @override
  Widget build(BuildContext context) => MaterialApp(
    debugShowCheckedModeBanner: false,
    title: 'Aarogya Drishti',
    theme: ThemeData(
      useMaterial3: true,
      scaffoldBackgroundColor: const Color(0xfff3f7fa),
      colorScheme: ColorScheme.fromSeed(
        seedColor: teal,
        primary: teal,
        surface: Colors.white,
      ),
      appBarTheme: const AppBarTheme(
        backgroundColor: Color(0xfff3f7fa),
        foregroundColor: navy,
      ),
    ),
    home: const Home(),
  );
}

class Home extends StatefulWidget {
  const Home({super.key});
  @override
  State<Home> createState() => _HomeState();
}

class _HomeState extends State<Home> {
  int language = 0;
  bool busy = false;
  Future<void> launch(String action) async {
    if (busy) return;
    busy = true;
    try {
      await bridge.invokeMethod<void>('open', {
        'language': locales[language],
        'action': action,
      });
    } on PlatformException {
      if (mounted)
        ScaffoldMessenger.of(context)
            .showSnackBar(SnackBar(content: Text(messages[language][12])));
    } finally {
      busy = false;
    }
  }

  @override
  Widget build(BuildContext context) {
    final t = messages[language];
    Widget tile(IconData icon, String title, String sub, VoidCallback tap) =>
        Card(
          color: Colors.white,
          elevation: 0,
          margin: const EdgeInsets.only(bottom: 12),
          shape: RoundedRectangleBorder(
            borderRadius: BorderRadius.circular(20),
            side: const BorderSide(color: Color(0xffdce7ef)),
          ),
          clipBehavior: Clip.antiAlias,
          child: ListTile(
            contentPadding: const EdgeInsets.symmetric(
              horizontal: 16,
              vertical: 8,
            ),
            leading: CircleAvatar(
              backgroundColor: const Color(0xffe0f5f1),
              child: Icon(icon, color: teal),
            ),
            title: Text(
              title,
              style: const TextStyle(
                fontSize: 16,
                fontWeight: FontWeight.w700,
                color: navy,
              ),
            ),
            subtitle: Text(
              sub,
              style: const TextStyle(color: Color(0xff486374), fontSize: 13),
            ),
            trailing: const Icon(Icons.chevron_right),
            onTap: tap,
          ),
        );
    return Scaffold(
      body: SafeArea(
        child: Center(
          child: ConstrainedBox(
            constraints: const BoxConstraints(maxWidth: 620),
            child: ListView(
              padding: const EdgeInsets.fromLTRB(18, 16, 18, 22),
              children: [
                Row(
                  children: [
                    const Expanded(
                      child: Text(
                        'Aarogya Drishti',
                        style: TextStyle(
                          color: navy,
                          fontSize: 22,
                          fontWeight: FontWeight.w800,
                          letterSpacing: -.6,
                        ),
                      ),
                    ),
                    DropdownButtonHideUnderline(
                      child: DropdownButton<int>(
                        value: language,
                        items: [
                          for (int i = 0; i < 3; i++)
                            DropdownMenuItem(
                              value: i,
                              child: Text(
                                labels[i],
                                style: const TextStyle(
                                  fontWeight: FontWeight.w600,
                                ),
                              ),
                            ),
                        ],
                        onChanged: (v) {
                          if (v != null) setState(() => language = v);
                        },
                      ),
                    ),
                  ],
                ),
                const SizedBox(height: 12),
                Container(
                  padding: const EdgeInsets.all(20),
                  decoration: BoxDecoration(
                    color: navy,
                    borderRadius: BorderRadius.circular(26),
                  ),
                  child: Column(
                    crossAxisAlignment: CrossAxisAlignment.stretch,
                    children: [
                      Row(
                        children: [
                          ClipRRect(
                            borderRadius: BorderRadius.circular(16),
                            child: Image.asset(
                              'assets/brand.png',
                              width: 92,
                              height: 92,
                              cacheWidth: 300,
                            ),
                          ),
                          const Spacer(),
                          const Icon(
                            Icons.offline_bolt_outlined,
                            color: Color(0xff75ead9),
                            size: 18,
                          ),
                          const SizedBox(width: 5),
                          Text(
                            t[13],
                            style: const TextStyle(
                              color: Color(0xff75ead9),
                              fontWeight: FontWeight.w600,
                            ),
                          ),
                        ],
                      ),
                      const SizedBox(height: 16),
                      Text(
                        t[0],
                        style: const TextStyle(
                          fontSize: 27,
                          fontWeight: FontWeight.w700,
                          letterSpacing: -.6,
                          color: Colors.white,
                        ),
                      ),
                      const SizedBox(height: 7),
                      Text(
                        t[1],
                        style: const TextStyle(
                          fontSize: 15,
                          height: 1.42,
                          color: Color(0xffccdeef),
                        ),
                      ),
                      const SizedBox(height: 22),
                      FilledButton.icon(
                        style: FilledButton.styleFrom(
                          backgroundColor: const Color(0xff72efda),
                          foregroundColor: navy,
                          minimumSize: const Size(0, 52),
                        ),
                        onPressed: () => launch('camera'),
                        icon: const Icon(Icons.camera_alt_outlined),
                        label: Text(
                          t[2],
                          style: const TextStyle(
                            fontSize: 16,
                            fontWeight: FontWeight.bold,
                          ),
                        ),
                      ),
                      const SizedBox(height: 10),
                      OutlinedButton.icon(
                        style: OutlinedButton.styleFrom(
                          foregroundColor: Colors.white,
                          side: const BorderSide(color: Color(0xff7186a0)),
                          minimumSize: const Size(0, 50),
                        ),
                        onPressed: () => launch('gallery'),
                        icon: const Icon(Icons.photo_outlined),
                        label: Text(t[3], style: const TextStyle(fontSize: 16)),
                      ),
                      TextButton.icon(
                        onPressed: () => launch('samples'),
                        icon: const Icon(Icons.collections_outlined, size: 17),
                        label: Text(t[4]),
                        style: TextButton.styleFrom(
                          foregroundColor: const Color(0xff9cdeff),
                        ),
                      ),
                    ],
                  ),
                ),
                const SizedBox(height: 18),
                tile(
                  Icons.location_on_outlined,
                  t[5],
                  t[6],
                  () => Navigator.push(
                    context,
                    MaterialPageRoute<void>(
                      builder: (_) => DirectoryPage(language: language),
                    ),
                  ),
                ),
                tile(Icons.badge_outlined, t[7], t[8], () => launch('connect')),
                const SizedBox(height: 5),
                Text(
                  t[9],
                  textAlign: TextAlign.center,
                  style: const TextStyle(
                    fontSize: 13,
                    color: Color(0xff455f72),
                    fontWeight: FontWeight.w600,
                  ),
                ),
                TextButton.icon(
                  onPressed: () => bridge.invokeMethod<void>('permissions'),
                  icon: const Icon(Icons.settings_outlined, size: 19),
                  label: Text(const ['App permissions', 'యాప్ అనుమతులు', 'ऐप की अनुमतियाँ'][language]),
                ),
                const Text(
                'Flutter 1.3.5  ·  ${String.fromEnvironment("REVISION", defaultValue: "local")}',
                  textAlign: TextAlign.center,
                  style: TextStyle(color: Color(0xff506d80), fontSize: 12),
                ),
              ],
            ),
          ),
        ),
      ),
    );
  }
}

class Village {
  final List<String> fields;
  final String index;
  Village(this.fields) : index = fields.join(' ').toLowerCase();
  factory Village.parse(List<dynamic> row) =>
      Village(row.map((e) => e?.toString() ?? '').toList());
  String name(int lang) =>
      lang == 1 && fields[1].isNotEmpty ? fields[1] : fields[0];
  String mandal(int lang) =>
      fields[2 + lang].isEmpty ? fields[2] : fields[2 + lang];
  bool matches(String query) => index.contains(query.trim().toLowerCase());
}

class DirectoryPage extends StatefulWidget {
  final int language;
  const DirectoryPage({super.key, required this.language});
  @override
  State<DirectoryPage> createState() => _DirectoryPageState();
}

class _DirectoryPageState extends State<DirectoryPage> {
  String query = '';
  late final Future<List<Village>> rows = rootBundle
      .loadString('assets/villages.json')
      .then(
        (s) => (jsonDecode(s) as List)
            .cast<List<dynamic>>()
            .map(Village.parse)
            .toList(),
      );
  @override
  Widget build(BuildContext context) {
    final lang = widget.language, t = messages[lang];
    return Scaffold(
      appBar: AppBar(title: Text(t[5])),
      body: SafeArea(
        child: Column(
          children: [
            Padding(
              padding: const EdgeInsets.all(14),
              child: TextField(
                decoration: InputDecoration(
                  prefixIcon: const Icon(Icons.search),
                  labelText: t[10],
                  border: OutlineInputBorder(
                    borderRadius: BorderRadius.circular(18),
                  ),
                ),
                onChanged: (v) => setState(() => query = v),
              ),
            ),
            Expanded(
              child: FutureBuilder<List<Village>>(
                future: rows,
                builder: (context, snapshot) {
                  if (snapshot.hasError) return Center(child: Text(t[14]));
                  final data = snapshot.data;
                  if (data == null)
                    return const Center(child: CircularProgressIndicator());
                  final hits = data.where((row) => row.matches(query)).toList();
                  if (hits.isEmpty) return Center(child: Text(t[11]));
                  return ListView.separated(
                    key: ValueKey(query),
                    keyboardDismissBehavior:
                        ScrollViewKeyboardDismissBehavior.onDrag,
                    itemCount: hits.length,
                    separatorBuilder: (_, i) => const Divider(height: 1),
                    itemBuilder: (_, i) {
                      final v = hits[i];
                      return ListTile(
                        title: Text(
                          v.name(lang),
                          style: const TextStyle(fontWeight: FontWeight.w600),
                        ),
                        subtitle: Text(
                          [
                            v.mandal(lang),
                            v.fields[6],
                          ].where((s) => s.isNotEmpty).join(' · '),
                        ),
                        trailing: Text(
                          v.fields[5],
                          style: const TextStyle(
                            color: teal,
                            fontWeight: FontWeight.w700,
                          ),
                        ),
                      );
                    },
                  );
                },
              ),
            ),
          ],
        ),
      ),
    );
  }
}
