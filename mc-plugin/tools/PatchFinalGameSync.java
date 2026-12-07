import java.io.ByteArrayInputStream;
import java.io.DataInputStream;
import java.io.IOException;
import java.lang.classfile.ClassFile;
import java.lang.classfile.ClassHierarchyResolver;
import java.lang.classfile.ClassTransform;
import java.lang.classfile.CodeTransform;
import java.lang.classfile.Label;
import java.lang.classfile.MethodModel;
import java.lang.classfile.Opcode;
import java.lang.classfile.instruction.InvokeInstruction;
import java.lang.constant.ClassDesc;
import java.lang.constant.MethodTypeDesc;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.StandardOpenOption;
import java.security.MessageDigest;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.HexFormat;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.concurrent.atomic.AtomicInteger;
import java.util.zip.ZipEntry;
import java.util.zip.ZipFile;
import java.util.zip.ZipOutputStream;

/**
 * JDK 25 source launcher tool. Never edits the input JAR and refuses unknown input.
 * Usage (Gson is a Paper-provided dependency, not bundled in this plugin):
 *   java --class-path GSON.jar mc-plugin/tools/PatchFinalGameSync.java ORIGINAL.jar NEW-STAGING.jar
 *
 * The bootstrap registers FinalGame in SrcGameManager, without assigning the
 * plugin's old finalGame field. Replace only sample()'s getFinalGame invocation.
 * Runtime logic after replacement:
 *   Game registered = plugin.getGameManager().getById("final");
 *   FinalGame finale = registered instanceof FinalGame ? (FinalGame) registered : null;
 * The existing state/team checks, clocks, scoring and completion logic are kept.
 */
public final class PatchFinalGameSync {
    static final String ORIGINAL_SHA256 = "5ef257ad819a5f9a3d5edd0df3f6b911d988ec94d89747be542c93f0d3487eda";
    static final String TARGET = "hitwabc/websync/WebSyncService.class";
    static final ClassDesc PLUGIN = ClassDesc.of("hitwabc.SuperRabbitCompetitionPlugin");
    static final ClassDesc MANAGER = ClassDesc.of("hitwabc.core.SrcGameManager");
    static final ClassDesc GAME = ClassDesc.of("hitwabc.core.Game");
    static final ClassDesc FINALE = ClassDesc.of("hitwabc.games.finale.FinalGame");

    static void require(boolean condition, String message) {
        if (!condition) throw new IllegalStateException(message);
    }

    static String sha(byte[] bytes) throws Exception {
        return HexFormat.of().formatHex(MessageDigest.getInstance("SHA-256").digest(bytes));
    }

    static boolean sample(MethodModel method) {
        return method.methodName().equalsString("sample") && method.methodType().equalsString("()V");
    }

    static boolean oldLookup(InvokeInstruction invoke) {
        return invoke.opcode() == Opcode.INVOKEVIRTUAL
            && invoke.owner().asSymbol().equals(PLUGIN)
            && invoke.name().equalsString("getFinalGame")
            && invoke.typeSymbol().equals(MethodTypeDesc.of(FINALE));
    }

    static byte[] patch(ZipFile archive, byte[] original) throws Exception {
        ClassHierarchyResolver bukkitHierarchy = desc -> {
            // Only the public Bukkit hierarchy needed by this unmodified class.
            // This is structural verification, not a running Paper-server test.
            if (desc.equals(ClassDesc.of("org.bukkit.plugin.Plugin"))) return ClassHierarchyResolver.ClassHierarchyInfo.ofInterface();
            if (desc.equals(ClassDesc.of("org.bukkit.plugin.java.JavaPlugin"))) return ClassHierarchyResolver.ClassHierarchyInfo.ofClass(ClassDesc.of("org.bukkit.plugin.PluginBase"));
            if (desc.equals(ClassDesc.of("org.bukkit.plugin.PluginBase"))) return ClassHierarchyResolver.ClassHierarchyInfo.ofClass(ClassDesc.of("java.lang.Object"));
            return null;
        };
        var resolver = bukkitHierarchy.orElse(ClassHierarchyResolver.ofResourceParsing(desc -> {
            String name = desc.descriptorString();
            if (!name.startsWith("L") || !name.endsWith(";")) return null;
            String resource = name.substring(1, name.length() - 1) + ".class";
            ZipEntry entry = archive.getEntry(resource);
            try {
                return entry == null ? ClassLoader.getSystemResourceAsStream(resource) : archive.getInputStream(entry);
            } catch (IOException failure) {
                throw new IllegalStateException("Could not read class hierarchy resource", failure);
            }
        })).cached();
        var cf = ClassFile.of(ClassFile.ClassHierarchyResolverOption.of(resolver));
        var model = cf.parse(original);
        require(model.methods().stream().filter(PatchFinalGameSync::sample).count() == 1, "Expected one sample() method");
        var originalErrors = cf.verify(model);
        require(originalErrors.isEmpty(), "Original class failed ClassFile verification: " + originalErrors);
        AtomicInteger changed = new AtomicInteger();
        CodeTransform transform = (builder, element) -> {
            if (element instanceof InvokeInstruction invoke && oldLookup(invoke)) {
                changed.incrementAndGet();
                Label typed = builder.newLabel();
                Label done = builder.newLabel();
                // The existing operand is the non-null plugin receiver.
                builder.invokevirtual(PLUGIN, "getGameManager", MethodTypeDesc.of(MANAGER))
                    .ldc("final")
                    .invokevirtual(MANAGER, "getById", MethodTypeDesc.of(GAME, ClassDesc.of("java.lang.String")))
                    .dup().instanceOf(FINALE).ifne(typed)
                    .pop().aconst_null().goto_(done)
                    .labelBinding(typed).checkcast(FINALE).labelBinding(done);
            } else {
                builder.with(element);
            }
        };
        byte[] patched = cf.transformClass(model, ClassTransform.transformingMethodBodies(PatchFinalGameSync::sample, transform));
        require(changed.get() == 1, "Expected exactly one getFinalGame() invocation in sample()");
        var verifyErrors = cf.verify(patched);
        require(verifyErrors.isEmpty(), "Patched class verification failed: " + verifyErrors);
        var next = cf.parse(patched);
        long remaining = next.methods().stream().filter(PatchFinalGameSync::sample)
            .flatMap(method -> method.code().orElseThrow().elementStream())
            .filter(element -> element instanceof InvokeInstruction invoke && oldLookup(invoke)).count();
        require(remaining == 0, "Old final lookup remains in sample()");
        Map<String, byte[]> beforeMethods = rawMethods(original);
        Map<String, byte[]> afterMethods = rawMethods(patched);
        require(beforeMethods.keySet().equals(afterMethods.keySet()), "Method set changed");
        List<String> changedMethods = new ArrayList<>();
        for (String name : beforeMethods.keySet()) {
            if (!Arrays.equals(beforeMethods.get(name), afterMethods.get(name))) changedMethods.add(name);
        }
        require(changedMethods.equals(List.of("sample()V")), "Unexpected method bytes changed: " + changedMethods);
        return patched;
    }

    // Retain and compare complete method_info bytes, including Code/StackMapTable
    // and all method attributes. Shared constant-pool indices remain stable.
    static Map<String, byte[]> rawMethods(byte[] bytes) throws Exception {
        var stream = new ByteArrayInputStream(bytes);
        var in = new DataInputStream(stream);
        require(in.readInt() == 0xcafebabe, "Invalid class file");
        in.skipNBytes(4);
        int poolSize = in.readUnsignedShort();
        String[] utf8 = new String[poolSize];
        for (int index = 1; index < poolSize; index++) {
            int tag = in.readUnsignedByte();
            switch (tag) {
                case 1 -> utf8[index] = in.readUTF();
                case 3, 4, 9, 10, 11, 12, 17, 18 -> in.skipNBytes(4);
                case 5, 6 -> { in.skipNBytes(8); index++; }
                case 7, 8, 16, 19, 20 -> in.skipNBytes(2);
                case 15 -> in.skipNBytes(3);
                default -> throw new IllegalStateException("Unknown constant-pool tag: " + tag);
            }
        }
        in.skipNBytes(6);
        in.skipNBytes(in.readUnsignedShort() * 2L);
        int fields = in.readUnsignedShort();
        for (int i = 0; i < fields; i++) { in.skipNBytes(6); skipAttributes(in); }
        int methods = in.readUnsignedShort();
        Map<String, byte[]> result = new LinkedHashMap<>();
        for (int i = 0; i < methods; i++) {
            int start = bytes.length - stream.available();
            in.readUnsignedShort();
            String name = utf8[in.readUnsignedShort()] + utf8[in.readUnsignedShort()];
            skipAttributes(in);
            require(result.put(name, Arrays.copyOfRange(bytes, start, bytes.length - stream.available())) == null, "Duplicate method");
        }
        return result;
    }

    static void skipAttributes(DataInputStream in) throws Exception {
        int count = in.readUnsignedShort();
        for (int i = 0; i < count; i++) { in.readUnsignedShort(); in.skipNBytes(Integer.toUnsignedLong(in.readInt())); }
    }

    public static void main(String[] args) throws Exception {
        require(Runtime.version().feature() >= 25, "JDK 25 or newer required");
        require(args.length == 2, "Usage: PatchFinalGameSync.java ORIGINAL.jar NEW-STAGING.jar");
        Path input = Path.of(args[0]).toAbsolutePath().normalize();
        Path output = Path.of(args[1]).toAbsolutePath().normalize();
        require(!Files.isSymbolicLink(input) && Files.isRegularFile(input), "Input must be a regular non-link file");
        require(!Files.exists(output) && !Files.isSymbolicLink(output) && !input.equals(output), "Output must be a new, separate staging path");
        require(sha(Files.readAllBytes(input)).equals(ORIGINAL_SHA256), "Original JAR SHA-256 differs; refusing to patch");
        Map<String, byte[]> originals = new LinkedHashMap<>();
        byte[] replacement;
        int count;
        try (ZipFile archive = new ZipFile(input.toFile())) {
            var entries = archive.entries();
            while (entries.hasMoreElements()) {
                ZipEntry entry = entries.nextElement();
                require(!entry.getName().toUpperCase(java.util.Locale.ROOT).matches("META-INF/(?:[^/]+\\.(?:SF|RSA|DSA|EC)|SIG-[^/]+)"), "Signed JAR must not be patched");
                require(originals.put(entry.getName(), archive.getInputStream(entry).readAllBytes()) == null, "Duplicate JAR entry");
            }
            require(originals.containsKey(TARGET), "Target class missing");
            count = originals.size();
            replacement = patch(archive, originals.get(TARGET));
            try (var out = new ZipOutputStream(Files.newOutputStream(output, StandardOpenOption.CREATE_NEW))) {
                out.setLevel(9);
                entries = archive.entries();
                while (entries.hasMoreElements()) {
                    ZipEntry source = entries.nextElement();
                    ZipEntry entry = new ZipEntry(source.getName());
                    entry.setMethod(source.getMethod());
                    if (source.getTime() != -1) entry.setTime(source.getTime());
                    if (source.getComment() != null) entry.setComment(source.getComment());
                    if (source.getExtra() != null) entry.setExtra(source.getExtra());
                    byte[] content = source.getName().equals(TARGET) ? replacement : originals.get(source.getName());
                    if (entry.getMethod() == ZipEntry.STORED) {
                        var crc = new java.util.zip.CRC32(); crc.update(content);
                        entry.setSize(content.length); entry.setCompressedSize(content.length); entry.setCrc(crc.getValue());
                    }
                    out.putNextEntry(entry); out.write(content); out.closeEntry();
                }
            }
        }
        List<String> changedEntries = new ArrayList<>();
        try (ZipFile patched = new ZipFile(output.toFile())) {
            require(patched.size() == count, "JAR entry count changed");
            var entries = patched.entries();
            List<String> order = new ArrayList<>();
            while (entries.hasMoreElements()) {
                ZipEntry entry = entries.nextElement(); order.add(entry.getName());
                require(originals.containsKey(entry.getName()), "Unexpected JAR member");
                if (!Arrays.equals(originals.get(entry.getName()), patched.getInputStream(entry).readAllBytes())) changedEntries.add(entry.getName());
            }
            require(order.equals(new ArrayList<>(originals.keySet())), "JAR entry order changed");
        }
        require(changedEntries.equals(List.of(TARGET)), "Unexpected changed JAR entries: " + changedEntries);
        String report = "{\n  \"originalSha256\":\"" + ORIGINAL_SHA256 + "\",\n  \"patchedSha256\":\"" + sha(Files.readAllBytes(output))
            + "\",\n  \"entries\":" + count + ",\n  \"changedEntry\":\"" + TARGET
            + "\",\n  \"changedMethod\":\"sample()V\",\n  \"otherMethodsByteIdentical\":true,\n  \"otherEntriesByteIdentical\":true,\n  \"classFileVerifierPassed\":true,\n  \"signatureEntries\":0\n}\n";
        Files.writeString(output.resolveSibling(output.getFileName() + ".verification.json"), report, StandardCharsets.UTF_8, StandardOpenOption.CREATE_NEW);
        System.out.print(report);
    }
}
