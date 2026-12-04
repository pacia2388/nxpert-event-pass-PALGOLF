using Microsoft.EntityFrameworkCore.Migrations;

#nullable disable

namespace EventRegistration.Api.Migrations;

public partial class EventDefaultCheckInImage : Migration
{
    protected override void Up(MigrationBuilder migrationBuilder)
    {
        migrationBuilder.AddColumn<string>(
            name: "DefaultCheckInImageFile",
            table: "Events",
            type: "nvarchar(69)",
            maxLength: 69,
            nullable: true);
    }

    protected override void Down(MigrationBuilder migrationBuilder)
    {
        migrationBuilder.DropColumn(name: "DefaultCheckInImageFile", table: "Events");
    }
}
