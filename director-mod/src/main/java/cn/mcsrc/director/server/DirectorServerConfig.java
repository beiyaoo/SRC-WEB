package cn.mcsrc.director.server;

import com.google.gson.Gson;
import com.google.gson.GsonBuilder;
import com.google.gson.JsonParseException;

import java.io.IOException;
import java.io.Reader;
import java.nio.charset.StandardCharsets;
import java.nio.file.AtomicMoveNotSupportedException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.StandardCopyOption;
import java.util.LinkedHashSet;
import java.util.Set;
import java.util.UUID;

/** Only Minecraft UUIDs and an optional scoreboard name are persisted here. */
public final class DirectorServerConfig {
    private static final Gson GSON = new GsonBuilder().setPrettyPrinting().create();

    private boolean enabled = true;
    private boolean allowOperators = true;
    private Set<UUID> allowedPlayers = new LinkedHashSet<>();
    private Set<UUID> revokedPlayers = new LinkedHashSet<>();
    private String scoreObjective = "";

    public static DirectorServerConfig defaults() {
        return new DirectorServerConfig();
    }

    public static DirectorServerConfig disabled() {
        DirectorServerConfig config = defaults();
        config.enabled = false;
        return config;
    }

    public static DirectorServerConfig load(Path path) throws IOException {
        if (!Files.exists(path)) {
            DirectorServerConfig config = defaults();
            config.save(path);
            return config;
        }
        if (Files.size(path) > 65536) throw new IOException("Director config exceeds 64 KiB");
        try (Reader reader = Files.newBufferedReader(path, StandardCharsets.UTF_8)) {
            DirectorServerConfig config = GSON.fromJson(reader, DirectorServerConfig.class);
            if (config == null || config.allowedPlayers == null || config.revokedPlayers == null
                    || config.allowedPlayers.contains(null) || config.revokedPlayers.contains(null)
                    || config.allowedPlayers.size() > 1024 || config.revokedPlayers.size() > 1024
                    || config.scoreObjective == null || config.scoreObjective.length() > 64
                    || config.scoreObjective.chars().anyMatch(Character::isISOControl)) {
                throw new IOException("Invalid director server config");
            }
            config.scoreObjective = config.scoreObjective.trim();
            return config;
        } catch (JsonParseException | IllegalArgumentException exception) {
            throw new IOException("Invalid director server config", exception);
        }
    }

    public void save(Path path) throws IOException {
        Files.createDirectories(path.toAbsolutePath().getParent());
        Path pending = Files.createTempFile(path.toAbsolutePath().getParent(), "srcdirector-", ".tmp");
        try {
            Files.writeString(pending, GSON.toJson(this) + "\n", StandardCharsets.UTF_8);
            try {
                Files.move(pending, path, StandardCopyOption.ATOMIC_MOVE, StandardCopyOption.REPLACE_EXISTING);
            } catch (AtomicMoveNotSupportedException exception) {
                Files.move(pending, path, StandardCopyOption.REPLACE_EXISTING);
            }
        } finally {
            Files.deleteIfExists(pending);
        }
    }

    public boolean enabled() {
        return enabled;
    }

    public boolean allows(UUID uuid, boolean operator) {
        return enabled && !revokedPlayers.contains(uuid)
                && (allowedPlayers.contains(uuid) || (allowOperators && operator));
    }

    public String scoreObjective() {
        return scoreObjective;
    }

    public DirectorServerConfig withAllowed(UUID uuid, boolean allowed) {
        DirectorServerConfig copy = copy();
        if (allowed) {
            copy.allowedPlayers.add(uuid);
            copy.revokedPlayers.remove(uuid);
        } else {
            copy.allowedPlayers.remove(uuid);
            copy.revokedPlayers.add(uuid);
        }
        return copy;
    }

    public DirectorServerConfig withScoreObjective(String objective) {
        if (objective == null || objective.length() > 64 || objective.chars().anyMatch(Character::isISOControl)) {
            throw new IllegalArgumentException("Invalid scoreboard objective");
        }
        DirectorServerConfig copy = copy();
        copy.scoreObjective = objective.trim();
        return copy;
    }

    private DirectorServerConfig copy() {
        DirectorServerConfig copy = defaults();
        copy.enabled = enabled;
        copy.allowOperators = allowOperators;
        copy.allowedPlayers = new LinkedHashSet<>(allowedPlayers);
        copy.revokedPlayers = new LinkedHashSet<>(revokedPlayers);
        copy.scoreObjective = scoreObjective;
        return copy;
    }
}
