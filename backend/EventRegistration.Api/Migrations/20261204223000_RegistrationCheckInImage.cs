using Microsoft.EntityFrameworkCore.Migrations;

#nullable disable

namespace EventRegistration.Api.Migrations;

public partial class RegistrationCheckInImage : Migration
{
    protected override void Up(MigrationBuilder migrationBuilder)
    {
        migrationBuilder.AddColumn<string>(
            name: "CheckInImageFile",
            table: "Registrations",
            type: "nvarchar(69)",
            maxLength: 69,
            nullable: true);

        migrationBuilder.AddColumn<bool>(
            name: "ShowOverlay",
            table: "Registrations",
            type: "bit",
            nullable: false,
            defaultValue: true);
    }

    protected override void Down(MigrationBuilder migrationBuilder)
    {
        migrationBuilder.DropColumn(name: "CheckInImageFile", table: "Registrations");
        migrationBuilder.DropColumn(name: "ShowOverlay", table: "Registrations");
    }
}
