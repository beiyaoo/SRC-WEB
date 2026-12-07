package cn.mcsrc.director;

import java.util.List;

/** Read-only data published exclusively to authorized spectator connections. */
public record DirectorSnapshot(
        boolean authorized, long serverTick, int updateIntervalTicks,
        List<PlayerData> players, String targetUuid,
        List<ItemData> inventory, List<ItemData> equipment, String message) {
    public static DirectorSnapshot denied(String message) {
        return new DirectorSnapshot(false, 0, 10, List.of(), "", List.of(), List.of(), message);
    }

    public record PlayerData(
            String uuid, String name, String team, int teamColor, String dimension,
            double x, double y, double z, float health, float maxHealth, float absorption,
            int armor, int food, float saturation, int ping, int experienceLevel,
            boolean alive, boolean spectator, Integer score,
            ItemData mainHand, ItemData offHand, List<EffectData> effects) {}

    /** Slot 0..35 = inventory; equipment uses 0..3 = feet, legs, chest, head. */
    public record ItemData(int slot, String id, String name, int count, int damage, int maxDamage) {
        public static ItemData empty(int slot) {
            return new ItemData(slot, "minecraft:air", "", 0, 0, 0);
        }
    }

    public record EffectData(String name, int amplifier, int durationTicks) {}
}
